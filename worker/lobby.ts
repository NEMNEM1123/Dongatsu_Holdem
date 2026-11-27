import { DurableObject } from "cloudflare:workers";
import {
  DIFFICULTIES,
  type AdminOverview,
  type Difficulty,
  type HandDetail,
  type Leaderboard,
  type MeInfo,
  type MyRecords,
  type RoomSummary,
  type TableMode,
} from "../shared/protocol.ts";
import { AUTH, BOT, CHIPS, MIN_CLIENT_VERSION, RECORDS, ROOM, buyinRange, isLevel } from "../shared/rules.ts";
import { hashPassword, randomHex, safeEqual, sha256Hex } from "./crypto.ts";
import { Records, dayOf, nextMidnight } from "./records.ts";
import type { HandReport, RoomOptions } from "./room.ts";
import type { SeatRequest } from "./table.ts";

/** RPC로는 에러 종류가 전달되지 않아 결과 값으로 돌려준다 */
export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });

type UserRow = {
  id: number;
  nickname: string;
  pass_hash: string;
  salt: string;
  iterations: number;
  balance: number;
  is_admin: number;
  daily_day: string | null;
  broke_since: number | null;
};

type SeatRow = { seat_id: string; user_id: number; table_id: string; mode: TableMode; level: number; chips: number };

type RoomRow = { table_id: string; title: string; salt: string; pass_hash: string | null };

export interface AuthUser {
  id: number;
  nickname: string;
  isAdmin: boolean;
}

export class Lobby extends DurableObject<Env> {
  private sql: SqlStorage;
  private records: Records;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nickname TEXT NOT NULL,
        nick_key TEXT NOT NULL UNIQUE,
        pass_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        iterations INTEGER NOT NULL,
        balance INTEGER NOT NULL CHECK (balance >= 0),
        is_admin INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        daily_day TEXT,
        broke_since INTEGER
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        delta INTEGER NOT NULL,
        balance_after INTEGER NOT NULL,
        reason TEXT NOT NULL,
        table_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ledger_user ON ledger (user_id, id);
      CREATE TABLE IF NOT EXISTS tables (
        table_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        level INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS seats (
        seat_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE,
        table_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        level INTEGER NOT NULL,
        chips INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rooms (
        table_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        host TEXT NOT NULL,
        salt TEXT NOT NULL,
        pass_hash TEXT,
        started INTEGER NOT NULL DEFAULT 0,
        bots INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS login_failures (
        nick_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        locked_until INTEGER NOT NULL
      );
    `);
    this.records = new Records(this.sql);
  }

  private get maintenance(): boolean {
    return this.records.get("maintenance") === "1";
  }

  private one<T extends Record<string, SqlStorageValue>>(query: string, ...args: unknown[]): T | null {
    return (this.sql.exec<T>(query, ...args).toArray()[0] as T | undefined) ?? null;
  }

  private user(id: number): UserRow | null {
    return this.one<UserRow>("SELECT * FROM users WHERE id = ?", id);
  }

  /** 잔고를 바꾸는 유일한 통로. 항상 기록을 남긴다. */
  private moveChips(userId: number, delta: number, reason: string, tableId: string | null = null): void {
    const row = this.one<{ balance: number }>(
      "UPDATE users SET balance = balance + ? WHERE id = ? RETURNING balance",
      delta,
      userId,
    );
    if (!row) throw new Error("없는 사용자");
    this.sql.exec(
      "INSERT INTO ledger (user_id, delta, balance_after, reason, table_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      userId,
      delta,
      row.balance,
      reason,
      tableId,
      Date.now(),
    );
  }

  // ───────── 인증 ─────────

  private async createSession(userId: number): Promise<string> {
    const token = randomHex(32);
    this.sql.exec("DELETE FROM sessions WHERE expires_at < ?", Date.now());
    this.sql.exec(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
      await sha256Hex(token),
      userId,
      Date.now() + AUTH.sessionMs,
    );
    return token;
  }

  async register(nickname: unknown, password: unknown): Promise<Result<{ token: string }>> {
    this.records.countRequests(1, 1);
    if (typeof nickname !== "string" || !AUTH.nicknamePattern.test(nickname)) {
      return fail(400, "닉네임은 2~12자의 한글·영문·숫자·_ 만 가능합니다");
    }
    if (typeof password !== "string" || password.length < AUTH.passwordMin || password.length > AUTH.passwordMax) {
      return fail(400, `비밀번호는 ${AUTH.passwordMin}~${AUTH.passwordMax}자입니다`);
    }
    const key = nickname.toLowerCase();
    const taken = () => this.one("SELECT id FROM users WHERE nick_key = ?", key) !== null;
    if (taken()) return fail(409, "이미 사용 중인 닉네임입니다");

    const salt = randomHex(16);
    const hash = await hashPassword(password, salt);
    // 해시를 계산하는 동안 같은 닉네임이 가입했을 수 있다
    if (taken()) return fail(409, "이미 사용 중인 닉네임입니다");

    const userId = this.ctx.storage.transactionSync(() => {
      const { id } = this.one<{ id: number }>(
        `INSERT INTO users (nickname, nick_key, pass_hash, salt, iterations, balance, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?) RETURNING id`,
        nickname,
        key,
        hash,
        salt,
        AUTH.pbkdf2Iterations,
        Date.now(),
      )!;
      this.moveChips(id, CHIPS.start, "signup");
      return id;
    });
    await this.leaderboardChanged();
    return ok({ token: await this.createSession(userId) });
  }

  async login(nickname: unknown, password: unknown): Promise<Result<{ token: string }>> {
    this.records.countRequests(1, 1);
    const wrong = "닉네임 또는 비밀번호가 맞지 않습니다";
    if (typeof nickname !== "string" || typeof password !== "string" || password.length > AUTH.passwordMax) {
      return fail(401, wrong);
    }
    const key = nickname.toLowerCase();
    const user = this.one<UserRow>("SELECT * FROM users WHERE nick_key = ?", key);
    if (!user) return fail(401, wrong);

    const failures = this.one<{ count: number; locked_until: number }>(
      "SELECT count, locked_until FROM login_failures WHERE nick_key = ?",
      key,
    );
    if (failures && failures.locked_until > Date.now()) {
      return fail(429, "로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요");
    }
    // 해시를 계산하기 전에 시도 횟수부터 올려야 동시에 보낸 시도도 제한에 걸린다
    const count = (failures?.count ?? 0) + 1;
    const lock = count >= AUTH.loginMaxFailures;
    this.sql.exec(
      "INSERT OR REPLACE INTO login_failures (nick_key, count, locked_until) VALUES (?, ?, ?)",
      key,
      lock ? 0 : count,
      lock ? Date.now() + AUTH.loginLockMs : 0,
    );

    if (!safeEqual(await hashPassword(password, user.salt, user.iterations), user.pass_hash)) {
      return fail(401, wrong);
    }
    this.sql.exec("DELETE FROM login_failures WHERE nick_key = ?", key);
    return ok({ token: await this.createSession(user.id) });
  }

  async logout(token: string): Promise<void> {
    this.sql.exec("DELETE FROM sessions WHERE token_hash = ?", await sha256Hex(token));
  }

  async authenticate(token: string): Promise<AuthUser | null> {
    this.records.countRequests(1, 2);
    const row = this.one<UserRow>(
      `SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE token_hash = ? AND expires_at > ?`,
      await sha256Hex(token),
      Date.now(),
    );
    return row ? { id: row.id, nickname: row.nickname, isAdmin: row.is_admin === 1 } : null;
  }

  // ───────── 내 정보 ─────────

  async me(userId: number): Promise<MeInfo> {
    if (this.refreshBroke(userId)) await this.leaderboardChanged();
    const user = this.user(userId)!;
    const seat = this.seatOf(userId);
    return {
      maintenance: this.maintenance,
      dailyAvailable: user.daily_day !== dayOf(Date.now()),
      restoreAt: user.broke_since === null ? null : user.broke_since + CHIPS.restoreAfterMs,
      serverNow: Date.now(),
      id: user.id,
      nickname: user.nickname,
      balance: user.balance,
      isAdmin: user.is_admin === 1,
      minClientVersion: MIN_CLIENT_VERSION,
      seat: seat ? { tableId: seat.table_id, mode: seat.mode, level: seat.level, chips: seat.chips } : null,
    };
  }

  /**
   * 총 칩이 바닥난 시각을 기록하고, 시간이 지났으면 최소 칩을 채운다.
   * 칩을 채웠으면 true.
   */
  private refreshBroke(userId: number): boolean {
    const user = this.user(userId)!;
    const total = user.balance + (this.seatOf(userId)?.chips ?? 0);
    if (total >= CHIPS.brokeBelow) {
      if (user.broke_since !== null) this.sql.exec("UPDATE users SET broke_since = NULL WHERE id = ?", userId);
      return false;
    }
    if (this.seatOf(userId)) return false;
    if (user.broke_since === null) {
      this.sql.exec("UPDATE users SET broke_since = ? WHERE id = ?", Date.now(), userId);
      return false;
    }
    if (Date.now() < user.broke_since + CHIPS.restoreAfterMs) return false;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("UPDATE users SET broke_since = NULL WHERE id = ?", userId);
      this.moveChips(userId, CHIPS.restoreTo - user.balance, "restore");
    });
    return true;
  }

  async claimDaily(userId: number): Promise<Result<{ amount: number }>> {
    const today = dayOf(Date.now());
    const claimed = this.ctx.storage.transactionSync(() => {
      const row = this.one(
        "UPDATE users SET daily_day = ? WHERE id = ? AND (daily_day IS NULL OR daily_day <> ?) RETURNING id",
        today, userId, today,
      );
      if (row) this.moveChips(userId, CHIPS.daily, "daily");
      return row !== null;
    });
    if (!claimed) return fail(409, "오늘 출석 칩은 이미 받았습니다");
    this.refreshBroke(userId);
    await this.leaderboardChanged();
    return ok({ amount: CHIPS.daily });
  }

  // ───────── 기록·리더보드 ─────────

  myRecords(userId: number): MyRecords {
    return this.records.mine(userId, Date.now());
  }

  handDetail(userId: number, key: string): HandDetail | null {
    return this.records.hand(userId, key);
  }

  leaderboard(): Leaderboard {
    return this.records.leaderboard();
  }

  /** 바뀐 것이 있으면 마지막 계산에서 1분 뒤(이미 지났으면 곧바로)에 다시 계산한다 */
  private async leaderboardChanged(): Promise<void> {
    const due = Math.max(Date.now() + 1_000, this.records.leaderboard().computedAt + RECORDS.leaderboardIntervalMs);
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > due) await this.ctx.storage.setAlarm(due);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    this.records.countRequests(0, 1);
    this.records.prune(now);
    this.records.computeLeaderboard(now);
    // 변화가 없으면 날짜가 바뀔 때(오늘·이번 주 순위 초기화)만 깨어난다
    await this.ctx.storage.setAlarm(nextMidnight(now) + 1_000);
  }

  /** 비밀값을 확인하기 전에 시도 횟수를 올린다. 잠긴 상태면 false. 맞히면 호출한 쪽에서 지운다 */
  private countAttempt(lockKey: string): boolean {
    const failures = this.one<{ count: number; locked_until: number }>(
      "SELECT count, locked_until FROM login_failures WHERE nick_key = ?", lockKey,
    );
    if (failures && failures.locked_until > Date.now()) return false;
    const count = (failures?.count ?? 0) + 1;
    const lock = count >= AUTH.loginMaxFailures;
    this.sql.exec(
      "INSERT OR REPLACE INTO login_failures (nick_key, count, locked_until) VALUES (?, ?, ?)",
      lockKey, lock ? 0 : count, lock ? Date.now() + AUTH.loginLockMs : 0,
    );
    return true;
  }

  // ───────── 관리자 ─────────

  async claimAdmin(userId: number, key: unknown): Promise<Result<null>> {
    const secret = (this.env as Env & { ADMIN_KEY?: string }).ADMIN_KEY;
    if (!secret || secret.length < 12) return fail(403, "관리자 키가 설정되지 않았습니다 (12자 이상)");
    const lockKey = `#admin:${userId}`;
    if (!this.countAttempt(lockKey)) return fail(429, "잠시 후 다시 시도하세요");
    const matches = typeof key === "string" && safeEqual(await sha256Hex(key), await sha256Hex(secret));
    if (!matches) return fail(403, "관리자 키가 맞지 않습니다");
    this.sql.exec("DELETE FROM login_failures WHERE nick_key = ?", lockKey);
    this.sql.exec("UPDATE users SET is_admin = 1 WHERE id = ?", userId);
    return ok(null);
  }

  private allTables() {
    return this.sql
      .exec<{ table_id: string; mode: TableMode; level: number }>("SELECT table_id, mode, level FROM tables ORDER BY created_at")
      .toArray();
  }

  async adminOverview(): Promise<AdminOverview> {
    const tables = await Promise.all(
      this.allTables().map(async (t) => {
        const summary = await this.table(t.table_id).summary();
        return { tableId: t.table_id, mode: t.mode, level: t.level, players: summary?.players ?? [], handNo: summary?.handNo ?? 0 };
      }),
    );
    return {
      maintenance: this.maintenance,
      users: this.one<{ n: number }>("SELECT COUNT(*) AS n FROM users")!.n,
      usage: this.records.usageToday(),
      tables,
    };
  }

  async adminAdjustChips(nickname: unknown, delta: unknown): Promise<Result<{ balance: number }>> {
    if (typeof nickname !== "string" || !Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta as number) > 1e9) {
      return fail(400, "닉네임과 0이 아닌 정수 금액이 필요합니다");
    }
    const user = this.one<UserRow>("SELECT * FROM users WHERE nick_key = ?", nickname.toLowerCase());
    if (!user) return fail(404, "없는 사용자입니다");
    if (user.balance + (delta as number) < 0) return fail(409, `잔고(${user.balance})보다 많이 뺄 수 없습니다`);
    this.ctx.storage.transactionSync(() => this.moveChips(user.id, delta as number, "admin"));
    this.refreshBroke(user.id);
    await this.leaderboardChanged();
    return ok({ balance: this.user(user.id)!.balance });
  }

  private async shutTable(tableId: string, reason: "closed" | "maintenance", immediate: boolean): Promise<void> {
    // 테이블에 상태가 없으면(비정상) 기록된 칩을 돌려주고 정리한다
    if (!(await this.table(tableId).close(reason, immediate))) await this.tableClosed(tableId, 0);
  }

  async adminCloseTable(tableId: unknown): Promise<Result<null>> {
    if (typeof tableId !== "string" || !this.one("SELECT 1 AS x FROM tables WHERE table_id = ?", tableId)) {
      return fail(404, "없는 테이블입니다");
    }
    await this.shutTable(tableId, "closed", true);
    return ok(null);
  }

  /** 점검을 켜면 새 게임을 막고, 진행 중인 테이블은 이번 핸드가 끝나면 닫는다 */
  async adminSetMaintenance(on: unknown): Promise<Result<null>> {
    if (typeof on !== "boolean") return fail(400, "on 값이 필요합니다");
    this.records.set("maintenance", on ? "1" : "0");
    if (on) {
      for (const t of this.allTables()) await this.shutTable(t.table_id, "maintenance", false);
    }
    return ok(null);
  }

  // ───────── 테이블과 칩 이동 ─────────

  private table(tableId: string) {
    return this.env.TABLE.get(this.env.TABLE.idFromName(tableId));
  }

  private seatOf(userId: number): SeatRow | null {
    return this.one<SeatRow>("SELECT * FROM seats WHERE user_id = ?", userId);
  }

  private buyinProblem(userId: number, level: number, buyin: number): string | null {
    if (this.maintenance && !this.user(userId)!.is_admin) return "서버 점검 중입니다";
    const range = buyinRange(level);
    if (!Number.isInteger(buyin) || buyin < range.min || buyin > range.max) {
      return `바이인은 ${range.min}~${range.max} 사이여야 합니다`;
    }
    if (this.seatOf(userId)) return "이미 앉아 있는 테이블이 있습니다. 정리 중이면 잠시 후 다시 시도하세요";
    if (this.user(userId)!.balance < buyin) return "잔고가 부족합니다";
    return null;
  }

  /** 잔고에서 바이인을 빼고 착석 기록을 만든다. await 없이 한 번에 처리한다. */
  private reserve(userId: number, tableId: string, mode: TableMode, level: number, buyin: number): SeatRequest {
    const seatId = randomHex(12);
    const name = this.user(userId)!.nickname;
    this.ctx.storage.transactionSync(() => {
      this.moveChips(userId, -buyin, "buyin", tableId);
      this.sql.exec(
        "INSERT INTO seats (seat_id, user_id, table_id, mode, level, chips, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        seatId, userId, tableId, mode, level, buyin, Date.now(),
      );
    });
    return { userId, seatId, name, chips: buyin };
  }

  /** 테이블에서 잔고로. 착석 기록이 있을 때만 지급하므로 여러 번 불려도 한 번만 지급한다. */
  async cashOut(seatId: string, chips: number): Promise<void> {
    const userId = this.ctx.storage.transactionSync(() => {
      const seat = this.one<SeatRow>("DELETE FROM seats WHERE seat_id = ? RETURNING *", seatId);
      if (seat) this.moveChips(seat.user_id, chips, "cashout", seat.table_id);
      return seat?.user_id;
    });
    if (userId === undefined) return;
    this.refreshBroke(userId);
    await this.leaderboardChanged();
  }

  async reportHand(report: HandReport, requests: number): Promise<void> {
    const added = this.ctx.storage.transactionSync(() => {
      if (!this.records.addHand(report)) return false;
      for (const player of report.players) {
        this.sql.exec("UPDATE seats SET chips = ? WHERE seat_id = ?", player.stack, player.seatId);
      }
      return true;
    });
    if (!added) return;
    this.records.countRequests(0, requests + 1);
    await this.leaderboardChanged();
  }

  async tableClosed(tableId: string, requests: number): Promise<void> {
    this.records.countRequests(0, requests + 1);
    // 정상 종료라면 남은 착석 기록이 없다. 남아 있으면 마지막으로 알려진 칩을 돌려준다.
    for (const seat of this.sql.exec<SeatRow>("SELECT * FROM seats WHERE table_id = ?", tableId).toArray()) {
      await this.cashOut(seat.seat_id, seat.chips);
    }
    this.deleteTable(tableId);
  }

  private deleteTable(tableId: string): void {
    this.sql.exec("DELETE FROM rooms WHERE table_id = ?", tableId);
    this.sql.exec("DELETE FROM tables WHERE table_id = ?", tableId);
  }

  private async openTable(
    mode: TableMode,
    level: number,
    difficulty: Difficulty,
    entry: { userId: number; buyin: number },
    bots: number,
    room?: RoomOptions & { salt: string; passHash: string | null },
  ): Promise<string> {
    const tableId = randomHex(12);
    // 첫 await 전에 착석까지 기록해야 같은 사람이 두 곳에 앉지 않는다
    this.sql.exec("INSERT INTO tables (table_id, mode, level, created_at) VALUES (?, ?, ?, ?)", tableId, mode, level, Date.now());
    const human = this.reserve(entry.userId, tableId, mode, level, entry.buyin);
    if (room) {
      this.sql.exec(
        "INSERT INTO rooms (table_id, title, host, salt, pass_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        tableId, room.title, human.name, room.salt, room.passHash, Date.now(),
      );
    }
    try {
      const created = await this.table(tableId).create({
        id: tableId, mode, level, difficulty, humans: [human], bots,
        room: room && { title: room.title, locked: room.locked, hostUserId: room.hostUserId },
      });
      if (!created) throw new Error("테이블 생성 실패");
    } catch (error) {
      await this.cashOut(human.seatId, human.chips);
      this.deleteTable(tableId);
      throw error;
    }
    return tableId;
  }

  async startAi(
    userId: number,
    options: { level?: unknown; bots?: unknown; difficulty?: unknown; buyin?: unknown },
  ): Promise<Result<{ tableId: string }>> {
    const { level, bots, difficulty, buyin } = options;
    if (!isLevel(level)) return fail(400, "블라인드 단계가 잘못됐습니다");
    if (!Number.isInteger(bots) || (bots as number) < 1 || (bots as number) > BOT.maxInAiMode) {
      return fail(400, `AI는 1~${BOT.maxInAiMode}명입니다`);
    }
    if (!DIFFICULTIES.includes(difficulty as Difficulty)) return fail(400, "난이도가 잘못됐습니다");
    const problem = this.buyinProblem(userId, level, buyin as number);
    if (problem) return fail(409, problem);
    const tableId = await this.openTable(
      "ai", level, difficulty as Difficulty, { userId, buyin: buyin as number }, bots as number,
    );
    return ok({ tableId });
  }

  // ───────── 방 ─────────

  rooms(): RoomSummary[] {
    return this.sql
      .exec<{ table_id: string; title: string; host: string; level: number; locked: number; started: number; humans: number; bots: number }>(
        `SELECT r.table_id, r.title, r.host, t.level, r.pass_hash IS NOT NULL AS locked, r.started, r.bots, COUNT(s.seat_id) AS humans
         FROM rooms r JOIN tables t ON t.table_id = r.table_id JOIN seats s ON s.table_id = r.table_id
         GROUP BY r.table_id ORDER BY r.started, r.created_at DESC LIMIT ?`,
        ROOM.listLimit,
      )
      .toArray()
      .map((r) => ({
        tableId: r.table_id,
        title: r.title,
        host: r.host,
        level: r.level,
        locked: r.locked === 1,
        started: r.started === 1,
        humans: r.humans,
        bots: r.bots,
      }));
  }

  async createRoom(
    userId: number,
    options: { title?: unknown; password?: unknown; level?: unknown; buyin?: unknown },
  ): Promise<Result<{ tableId: string }>> {
    const { level, buyin } = options;
    if (!isLevel(level)) return fail(400, "블라인드 단계가 잘못됐습니다");
    const raw = typeof options.title === "string" ? options.title : "";
    const title = raw.replace(/[\p{C}\s]+/gu, " ").trim() || `${this.user(userId)!.nickname}의 방`;
    if (title.length > ROOM.titleMax) return fail(400, `방 제목은 ${ROOM.titleMax}자까지입니다`);
    const password = typeof options.password === "string" ? options.password : "";
    if (password && (password.length < ROOM.passwordMin || password.length > ROOM.passwordMax)) {
      return fail(400, `방 비밀번호는 ${ROOM.passwordMin}~${ROOM.passwordMax}자입니다 (비우면 공개 방)`);
    }
    const salt = randomHex(16);
    // 계정 비밀번호와 달리 방이 없어지면 함께 지워지는 값이라, 시도 횟수 제한과 가벼운 해시로 지킨다
    const passHash = password ? await sha256Hex(`${salt}:${password}`) : null;
    // 여기부터 착석 기록까지는 await 없이 이어진다
    const problem = this.buyinProblem(userId, level, buyin as number);
    if (problem) return fail(409, problem);
    const tableId = await this.openTable("room", level, ROOM.botDifficulty, { userId, buyin: buyin as number }, 0, {
      title, locked: passHash !== null, hostUserId: userId, salt, passHash,
    });
    return ok({ tableId });
  }

  async joinRoom(
    userId: number,
    options: { tableId?: unknown; password?: unknown; buyin?: unknown },
  ): Promise<Result<{ tableId: string }>> {
    const { tableId, buyin } = options;
    const gone = () => fail(404, "없어진 방입니다. 목록을 새로고침하세요");
    const find = () =>
      typeof tableId === "string"
        ? this.one<RoomRow & { level: number }>(
            "SELECT r.table_id, r.title, r.salt, r.pass_hash, t.level FROM rooms r JOIN tables t ON t.table_id = r.table_id WHERE r.table_id = ?",
            tableId,
          )
        : null;
    const room = find();
    if (!room) return gone();
    // 이미 이 방에 앉아 있으면 그대로 들여보낸다
    if (this.seatOf(userId)?.table_id === room.table_id) return ok({ tableId: room.table_id });

    if (room.pass_hash !== null) {
      const lockKey = `#room:${userId}`;
      if (!this.countAttempt(lockKey)) return fail(429, "비밀번호 시도가 너무 많습니다. 잠시 후 다시 시도하세요");
      const password = typeof options.password === "string" ? options.password.slice(0, ROOM.passwordMax + 1) : "";
      if (!safeEqual(await sha256Hex(`${room.salt}:${password}`), room.pass_hash)) return fail(403, "방 비밀번호가 맞지 않습니다");
      this.sql.exec("DELETE FROM login_failures WHERE nick_key = ?", lockKey);
      if (!find()) return gone();
    }

    const problem = this.buyinProblem(userId, room.level, buyin as number);
    if (problem) return fail(409, problem);
    const request = this.reserve(userId, room.table_id, "room", room.level, buyin as number);
    let seated = false;
    try {
      seated = await this.table(room.table_id).seat(request);
    } catch (error) {
      console.error("착석 실패", error);
    }
    if (!seated) {
      await this.cashOut(request.seatId, request.chips);
      return fail(409, "방이 가득 찼거나 닫히는 중입니다");
    }
    return ok({ tableId: room.table_id });
  }

  roomUpdated(tableId: string, host: string, started: boolean, bots: number): void {
    this.sql.exec("UPDATE rooms SET host = ?, started = ?, bots = ? WHERE table_id = ?", host, started ? 1 : 0, bots, tableId);
  }
}
