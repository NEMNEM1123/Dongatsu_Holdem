import { DurableObject } from "cloudflare:workers";
import { DIFFICULTIES, type Difficulty, type MeInfo, type QueueServerMessage, type TableMode } from "../shared/protocol.ts";
import { AUTH, BOT, CHIPS, MATCH, MAX_SEATS, MIN_CLIENT_VERSION, buyinRange, isLevel } from "../shared/rules.ts";
import { hashPassword, randomHex, safeEqual, sha256Hex } from "./crypto.ts";
import type { HandReport } from "./room.ts";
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
};

type SeatRow = { seat_id: string; user_id: number; table_id: string; mode: TableMode; level: number; chips: number };

type Waiter = { userId: number; level: number; buyin: number; since: number };

export interface AuthUser {
  id: number;
  nickname: string;
  isAdmin: boolean;
}

export class Lobby extends DurableObject<Env> {
  private sql: SqlStorage;
  /** 매칭은 한 번에 하나씩 처리해야 같은 사람·자리가 두 번 배정되지 않는다 */
  private matching: Promise<void> = Promise.resolve();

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
        created_at INTEGER NOT NULL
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
      CREATE TABLE IF NOT EXISTS login_failures (
        nick_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        locked_until INTEGER NOT NULL
      );
    `);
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
    return ok({ token: await this.createSession(userId) });
  }

  async login(nickname: unknown, password: unknown): Promise<Result<{ token: string }>> {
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
    const row = this.one<UserRow>(
      `SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE token_hash = ? AND expires_at > ?`,
      await sha256Hex(token),
      Date.now(),
    );
    return row ? { id: row.id, nickname: row.nickname, isAdmin: row.is_admin === 1 } : null;
  }

  // ───────── 내 정보 ─────────

  me(userId: number): MeInfo {
    const user = this.user(userId)!;
    const seat = this.seatOf(userId);
    return {
      id: user.id,
      nickname: user.nickname,
      balance: user.balance,
      isAdmin: user.is_admin === 1,
      minClientVersion: MIN_CLIENT_VERSION,
      seat: seat ? { tableId: seat.table_id, mode: seat.mode, level: seat.level, chips: seat.chips } : null,
    };
  }

  // ───────── 테이블과 칩 이동 ─────────

  private table(tableId: string) {
    return this.env.TABLE.get(this.env.TABLE.idFromName(tableId));
  }

  private seatOf(userId: number): SeatRow | null {
    return this.one<SeatRow>("SELECT * FROM seats WHERE user_id = ?", userId);
  }

  private buyinProblem(userId: number, level: number, buyin: number): string | null {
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
  cashOut(seatId: string, chips: number): void {
    this.ctx.storage.transactionSync(() => {
      const seat = this.one<SeatRow>("DELETE FROM seats WHERE seat_id = ? RETURNING *", seatId);
      if (seat) this.moveChips(seat.user_id, chips, "cashout", seat.table_id);
    });
  }

  reportHand(report: HandReport, _requests: number): void {
    for (const player of report.players) {
      this.sql.exec("UPDATE seats SET chips = ? WHERE seat_id = ?", player.stack, player.seatId);
    }
  }

  tableClosed(tableId: string, _requests: number): void {
    // 정상 종료라면 남은 착석 기록이 없다. 남아 있으면 마지막으로 알려진 칩을 돌려준다.
    for (const seat of this.sql.exec<SeatRow>("SELECT * FROM seats WHERE table_id = ?", tableId).toArray()) {
      this.cashOut(seat.seat_id, seat.chips);
    }
    this.sql.exec("DELETE FROM tables WHERE table_id = ?", tableId);
  }

  private async openTable(
    mode: TableMode,
    level: number,
    difficulty: Difficulty,
    entries: { userId: number; buyin: number }[],
    bots: number,
  ): Promise<string> {
    const tableId = randomHex(12);
    this.sql.exec("INSERT INTO tables (table_id, mode, level, created_at) VALUES (?, ?, ?, ?)", tableId, mode, level, Date.now());
    const humans = entries.map((e) => this.reserve(e.userId, tableId, mode, level, e.buyin));
    try {
      if (!(await this.table(tableId).create({ id: tableId, mode, level, difficulty, humans, bots }))) {
        throw new Error("테이블 생성 실패");
      }
    } catch (error) {
      for (const human of humans) this.cashOut(human.seatId, human.chips);
      this.sql.exec("DELETE FROM tables WHERE table_id = ?", tableId);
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
    for (const ws of this.queueSockets().filter((s) => this.waiter(s).userId === userId)) ws.close(1000, "ai");
    const tableId = await this.openTable(
      "ai", level, difficulty as Difficulty, [{ userId, buyin: buyin as number }], bots as number,
    );
    return ok({ tableId });
  }

  // ───────── 매칭 대기열 (WebSocket) ─────────

  private queueSockets(): WebSocket[] {
    return this.ctx.getWebSockets("queue").filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  private waiter(ws: WebSocket): Waiter {
    return ws.deserializeAttachment() as Waiter;
  }

  private tell(ws: WebSocket, message: QueueServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // 닫히는 중인 소켓
    }
  }

  private dismiss(ws: WebSocket, message: QueueServerMessage): void {
    this.tell(ws, message);
    ws.close(1000, message.t);
  }

  private announceQueue(level: number): void {
    const waiting = this.queueSockets().filter((ws) => this.waiter(ws).level === level);
    for (const ws of waiting) {
      this.tell(ws, { t: "queued", since: this.waiter(ws).since, waiting: waiting.length, serverNow: Date.now() });
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    const userId = Number(request.headers.get("x-user-id"));
    const url = new URL(request.url);
    const level = Number(url.searchParams.get("level"));
    const buyin = Number(url.searchParams.get("buyin"));
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    const response = new Response(null, { status: 101, webSocket: client });

    const seat = this.seatOf(userId);
    const problem = !isLevel(level) ? "블라인드 단계가 잘못됐습니다" : this.buyinProblem(userId, level, buyin);
    if (seat?.mode === "match" || problem) {
      server.accept();
      this.dismiss(server, seat?.mode === "match" ? { t: "matched", tableId: seat.table_id } : { t: "error", message: problem! });
      return response;
    }

    for (const old of this.queueSockets()) {
      if (this.waiter(old).userId === userId) old.close(4001, "replaced");
    }
    this.ctx.acceptWebSocket(server, ["queue"]);
    server.serializeAttachment({ userId, level, buyin, since: Date.now() } satisfies Waiter);
    this.ctx.waitUntil(this.queueMatch(level));
    return response;
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw !== JSON.stringify({ t: "fillbots" })) return;
    const waiter = this.waiter(ws);
    if (!MATCH.aiFillEnabled || Date.now() - waiter.since < MATCH.aiFillAfterMs) {
      this.tell(ws, { t: "error", message: "아직 AI를 부를 수 없습니다" });
      return;
    }
    await this.lock(async () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const problem = this.buyinProblem(waiter.userId, waiter.level, waiter.buyin);
      if (problem) return this.dismiss(ws, { t: "error", message: problem });
      const tableId = await this.openTable("match", waiter.level, MATCH.aiFillDifficulty, [waiter], MATCH.aiFillBots);
      this.dismiss(ws, { t: "matched", tableId });
    });
    this.announceQueue(waiter.level);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "bye");
    } catch {
      // 이미 닫힌 소켓
    }
    this.announceQueue(this.waiter(ws).level);
  }

  private lock(work: () => Promise<void>): Promise<void> {
    const run = this.matching.then(work).catch((error) => console.error("매칭 오류", error));
    this.matching = run;
    return run;
  }

  private async queueMatch(level: number): Promise<void> {
    await this.lock(() => this.match(level));
    this.announceQueue(level);
  }

  /** 같은 블라인드 단계 대기자만 묶는다 */
  private async match(level: number): Promise<void> {
    const waiting = () =>
      this.queueSockets()
        .filter((ws) => this.waiter(ws).level === level)
        .sort((a, b) => this.waiter(a).since - this.waiter(b).since);
    /** 대기하는 동안 잔고 등이 바뀐 사람은 돌려보낸다 */
    const valid = (ws: WebSocket): boolean => {
      if (ws.readyState !== WebSocket.OPEN) return false;
      const problem = this.buyinProblem(this.waiter(ws).userId, level, this.waiter(ws).buyin);
      if (problem) this.dismiss(ws, { t: "error", message: problem });
      return !problem;
    };

    // 1) 빈자리가 있는 테이블부터 채운다
    const open = this.sql
      .exec<{ table_id: string }>(
        `SELECT t.table_id FROM tables t JOIN seats s ON s.table_id = t.table_id
         WHERE t.mode = 'match' AND t.level = ? GROUP BY t.table_id
         HAVING COUNT(s.seat_id) < ? ORDER BY COUNT(s.seat_id) DESC, t.created_at`,
        level,
        MAX_SEATS,
      )
      .toArray();
    for (const ws of waiting()) {
      for (const { table_id } of open) {
        if (!valid(ws)) break;
        const w = this.waiter(ws);
        const request = this.reserve(w.userId, table_id, "match", level, w.buyin);
        let seated = false;
        try {
          seated = await this.table(table_id).seat(request);
        } catch (error) {
          console.error("착석 실패", error);
        }
        if (seated) {
          this.dismiss(ws, { t: "matched", tableId: table_id });
          break;
        }
        this.cashOut(request.seatId, request.chips);
      }
    }

    // 2) 남은 사람이 둘 이상이면 새 테이블
    for (;;) {
      const group = waiting().filter(valid).slice(0, MAX_SEATS);
      if (group.length < MATCH.minPlayers) return;
      const entries = group.map((ws) => this.waiter(ws));
      const tableId = await this.openTable("match", level, MATCH.aiFillDifficulty, entries, 0);
      for (const ws of group) this.dismiss(ws, { t: "matched", tableId });
    }
  }
}
