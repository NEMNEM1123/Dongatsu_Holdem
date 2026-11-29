import { DurableObject } from "cloudflare:workers";
import {
  activeHand, BLACKJACK_MOVES, blackjackMoves, blackjackPayout, blackjackStake, dealBlackjack, handBets, handValue, isBet, payoutOf,
  playBlackjack, upgradeBlackjack,
  type BlackjackMove, type BlackjackState,
} from "../shared/blackjack.ts";
import { fullDeck, shuffle } from "../shared/cards.ts";
import {
  DIFFICULTIES,
  FEEDBACK_CATEGORIES,
  type AdminFeedback,
  type FeedbackCategory,
  type MyFeedback,
  type AdminOverview,
  type AdminUser,
  type BlackjackRoomSummary,
  type BlackjackView,
  type GameTableMode,
  type Difficulty,
  type HandDetail,
  type Leaderboard,
  type MeInfo,
  type MyRecords,
  type PlayGame,
  type PlayStatsInfo,
  type OneCardMode,
  type OneCardRoomSummary,
  type RoomSummary,
  type SystemInfo,
  type TableMode,
} from "../shared/protocol.ts";
import {
  ADMIN, AUTH, BLACKJACK, BLACKJACK_TABLE, BLIND_LEVELS, BOT, BUYIN_MAX_BB, BUYIN_MIN_BB, CHIPS, CLIENT_VERSION, FEEDBACK, JOB, MAX_SEATS, MIN_CLIENT_VERSION, ONECARD, PLAY_STATS, RECORDS, ROOM,
  TIMING, buyinRange, isLevel,
} from "../shared/rules.ts";
import { BlackjackStore } from "./blackjack-store.ts";
import { hashPassword, randomHex, safeEqual, sha256Hex } from "./crypto.ts";
import { FeedbackStore, cleanText } from "./feedback.ts";
import { OneCardStore } from "./onecard-store.ts";
import { Records, dayOf, dayStart, nextMidnight } from "./records.ts";
import type { HandReport, RoomOptions } from "./room.ts";
import { PlayStats } from "./stats.ts";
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
};

type SeatRow = { seat_id: string; user_id: number; table_id: string; mode: TableMode; level: number; chips: number };

type BlackjackRow = { game_id: string; version: number; state: string };

/** 혼자 하기의 저장 형태. 플레이 시간을 세는 값이 덧붙는다 */
type SoloState = BlackjackState & { lastAt?: number; playedMs?: number };

/** 덱과 뒷면 카드를 뺀 화면용 값 */
function blackjackView(id: string, version: number, state: BlackjackState, balance: number): BlackjackView {
  const over = state.phase === "over";
  const dealer = over ? state.dealer : state.dealer.slice(0, 1);
  return {
    id,
    version,
    phase: state.phase,
    bet: handBets(state.hands),
    hands: state.hands.map((h) => ({
      cards: h.cards,
      total: handValue(h.cards).total,
      bet: h.bet,
      outcome: h.outcome,
      payout: over ? payoutOf(h.bet, h.outcome) : 0,
    })),
    active: state.phase === "playing" ? activeHand(state.hands) : null,
    insurance: state.insurance,
    dealer,
    dealerTotal: handValue(dealer).total,
    payout: blackjackPayout(state),
    moves: blackjackMoves(state, balance),
  };
}

type RoomRow = { table_id: string; title: string; salt: string; pass_hash: string | null };

export interface AuthUser {
  id: number;
  nickname: string;
  isAdmin: boolean;
}

export class Lobby extends DurableObject<Env> {
  private sql: SqlStorage;
  private records: Records;
  private feedback: FeedbackStore;
  private oneCard: OneCardStore;
  private bjTables: BlackjackStore;
  private stats: PlayStats;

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
        daily_day TEXT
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
      CREATE TABLE IF NOT EXISTS bans (
        user_id INTEGER PRIMARY KEY,
        reason TEXT NOT NULL,
        banned_by INTEGER NOT NULL,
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
      CREATE TABLE IF NOT EXISTS job_shifts (
        user_id INTEGER PRIMARY KEY,
        started_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS blackjack_games (
        user_id INTEGER PRIMARY KEY,
        game_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        bet INTEGER NOT NULL,
        state TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS login_failures (
        nick_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        locked_until INTEGER NOT NULL
      );
    `);
    // 이미 만들어진 rooms 테이블에는 나중에 생긴 열을 덧붙인다
    if (!this.sql.exec("SELECT * FROM rooms LIMIT 0").columnNames.includes("turn_seconds")) {
      this.sql.exec(`ALTER TABLE rooms ADD COLUMN turn_seconds INTEGER NOT NULL DEFAULT ${ROOM.turnSecondsDefault}`);
    }
    this.records = new Records(this.sql);
    this.stats = new PlayStats(this.sql, Date.now());
    this.feedback = new FeedbackStore(this.sql);
    const move = (userId: number, delta: number, reason: string, tableId: string) => this.moveChips(userId, delta, reason, tableId);
    this.oneCard = new OneCardStore(this.sql, move);
    this.bjTables = new BlackjackStore(this.sql, move);
  }

  private get maintenance(): boolean {
    return this.records.get("maintenance") === "1";
  }

  private one<T extends Record<string, SqlStorageValue>>(query: string, ...args: unknown[]): T | null {
    return (this.sql.exec<T>(query, ...args).toArray()[0] as T | undefined) ?? null;
  }

  /** 정지된 계정이면 사유, 아니면 null */
  private banOf(userId: number): string | null {
    return this.one<{ reason: string }>("SELECT reason FROM bans WHERE user_id = ?", userId)?.reason ?? null;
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
    // 비밀번호를 맞힌 본인에게만 정지 사실을 알린다
    const ban = this.banOf(user.id);
    if (ban !== null) return fail(403, ban ? `정지된 계정입니다 (사유: ${ban})` : "정지된 계정입니다");
    return ok({ token: await this.createSession(user.id) });
  }

  async logout(token: string): Promise<void> {
    this.sql.exec("DELETE FROM sessions WHERE token_hash = ?", await sha256Hex(token));
  }

  async authenticate(token: string): Promise<AuthUser | null> {
    this.records.countRequests(1, 2);
    const row = this.one<UserRow>(
      `SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE token_hash = ? AND expires_at > ? AND users.id NOT IN (SELECT user_id FROM bans)`,
      await sha256Hex(token),
      Date.now(),
    );
    return row ? { id: row.id, nickname: row.nickname, isAdmin: row.is_admin === 1 } : null;
  }

  // ───────── 내 정보 ─────────

  async me(userId: number): Promise<MeInfo> {
    const user = this.user(userId)!;
    const seat = this.seatOf(userId);
    return {
      maintenance: this.maintenance,
      dailyAvailable: user.daily_day !== dayOf(Date.now()),
      serverNow: Date.now(),
      id: user.id,
      nickname: user.nickname,
      balance: user.balance,
      isAdmin: user.is_admin === 1,
      minClientVersion: MIN_CLIENT_VERSION,
      seat: seat ? { tableId: seat.table_id, mode: seat.mode, level: seat.level, chips: seat.chips } : null,
      oneCard: this.oneCard.tableOf(userId),
      blackjackTable: this.bjTables.tableOf(userId),
    };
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
    await this.leaderboardChanged();
    return ok({ amount: CHIPS.daily });
  }

  // ───────── 알바 ─────────

  /** 칩이 걸린 게임에 앉아 있으면 어떤 게임인지. 한 번에 한 곳에만 앉는다 */
  private playingElsewhere(userId: number): string | null {
    if (this.seatOf(userId)) return "홀덤 테이블에 앉아 있습니다. 정리 중이면 잠시 후 다시 시도하세요";
    if (this.oneCard.tableOf(userId)) return "참가 중인 원카드가 있습니다. 정리 중이면 잠시 후 다시 시도하세요";
    if (this.bjTables.tableOf(userId)) return "앉아 있는 블랙잭 테이블이 있습니다. 정리 중이면 잠시 후 다시 시도하세요";
    return null;
  }

  private jobProblem(userId: number): string | null {
    const user = this.user(userId);
    if (!user || this.banOf(userId) !== null) return "정지된 계정입니다";
    return this.playingElsewhere(userId);
  }

  startJob(userId: number): Result<null> {
    const problem = this.jobProblem(userId);
    if (problem) return fail(409, problem);
    this.sql.exec("INSERT OR REPLACE INTO job_shifts (user_id, started_at) VALUES (?, ?)", userId, Date.now());
    return ok(null);
  }

  /** 시작 기록이 있고 최소 시간이 지났을 때 한 번만 지급한다. 검사부터 지급까지 await가 없다 */
  async finishJob(userId: number): Promise<Result<{ amount: number }>> {
    const shift = this.one<{ started_at: number }>("SELECT started_at FROM job_shifts WHERE user_id = ?", userId);
    if (!shift) return fail(409, "청소를 먼저 시작하세요");
    const worked = Date.now() - shift.started_at;
    if (worked < JOB.minMs) return fail(409, "너무 빨리 끝났습니다. 잠시 후 다시 시도하세요");
    const problem = worked > JOB.expireMs ? "시간이 너무 지났습니다. 다시 시작하세요" : this.jobProblem(userId);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM job_shifts WHERE user_id = ?", userId);
      if (!problem) this.moveChips(userId, JOB.reward, "job");
    });
    if (problem) return fail(409, problem);
    await this.leaderboardChanged();
    return ok({ amount: JOB.reward });
  }

  // ───────── 블랙잭 ─────────
  // 잔고 확인부터 저장까지 await가 없어, 겹쳐 온 요청이 칩을 두 번 움직이지 못한다

  private blackjackRow(userId: number): BlackjackRow | null {
    return this.one<BlackjackRow>("SELECT game_id, version, state FROM blackjack_games WHERE user_id = ?", userId);
  }

  private blackjackProblem(userId: number): string | null {
    const user = this.user(userId);
    if (!user || this.banOf(userId) !== null) return "정지된 계정입니다";
    if (this.maintenance && !user.is_admin) return "서버 점검 중입니다";
    return this.playingElsewhere(userId);
  }

  /** 진행 중인 판. 끝난 판은 남기지 않는다 */
  blackjack(userId: number): { game: BlackjackView | null } {
    const row = this.blackjackRow(userId);
    if (!row) return { game: null };
    const state = upgradeBlackjack(JSON.parse(row.state) as BlackjackState);
    return { game: blackjackView(row.game_id, row.version, state, this.user(userId)!.balance) };
  }

  /** 진행 중이면 저장하고, 끝났으면 지급하고 지운다. transaction 안에서 부른다 */
  private storeBlackjack(userId: number, id: string, version: number, state: SoloState): void {
    if (state.phase !== "over") {
      this.sql.exec(
        "INSERT OR REPLACE INTO blackjack_games (user_id, game_id, version, bet, state) VALUES (?, ?, ?, ?, ?)",
        userId, id, version, blackjackStake(state), JSON.stringify(state),
      );
      return;
    }
    this.sql.exec("DELETE FROM blackjack_games WHERE user_id = ?", userId);
    // 행동한 횟수(version)가 턴 수. 받자마자 끝난 판은 0이다
    this.stats.add("blackjack", state.playedMs ?? 0, version);
    const payout = blackjackPayout(state);
    if (payout > 0) this.moveChips(userId, payout, "blackjack-payout");
  }

  async startBlackjack(userId: number, bet: unknown): Promise<Result<BlackjackView>> {
    if (!isBet(bet)) {
      return fail(400, `베팅은 ${BLACKJACK.minBet}~${BLACKJACK.maxBet}칩, ${BLACKJACK.betStep}칩 단위입니다`);
    }
    const problem = this.blackjackProblem(userId);
    if (problem) return fail(409, problem);
    if (this.blackjackRow(userId)) return fail(409, "진행 중인 판이 있습니다");
    if (this.user(userId)!.balance < bet) return fail(409, "잔고가 부족합니다");
    const id = randomHex(12);
    const state = dealBlackjack(bet, shuffle(fullDeck()));
    this.ctx.storage.transactionSync(() => {
      this.moveChips(userId, -bet, "blackjack-bet");
      this.storeBlackjack(userId, id, 0, { ...state, lastAt: Date.now(), playedMs: 0 });
    });
    const view = blackjackView(id, 0, state, this.user(userId)!.balance);
    await this.leaderboardChanged();
    return ok(view);
  }

  async actBlackjack(userId: number, id: unknown, version: unknown, move: unknown): Promise<Result<BlackjackView>> {
    if (!BLACKJACK_MOVES.includes(move as BlackjackMove)) return fail(400, "잘못된 행동입니다");
    const problem = this.blackjackProblem(userId);
    if (problem) return fail(409, problem);
    const row = this.blackjackRow(userId);
    if (!row || row.game_id !== id || row.version !== version) return fail(409, "이미 처리됐거나 끝난 판입니다");
    const state = upgradeBlackjack(JSON.parse(row.state) as SoloState);
    // 잔고가 모자라면 더블·스플릿·인슈어런스는 목록에 없다
    if (!blackjackMoves(state, this.user(userId)!.balance).includes(move as BlackjackMove)) {
      return fail(409, "지금은 할 수 없는 행동입니다");
    }
    const next = playBlackjack(state, move as BlackjackMove);
    if (!next) return fail(409, "지금은 할 수 없는 행동입니다");
    this.ctx.storage.transactionSync(() => {
      // 더블·스플릿·인슈어런스로 더 건 칩
      const extra = blackjackStake(next) - blackjackStake(state);
      if (extra > 0) this.moveChips(userId, -extra, `blackjack-${move as BlackjackMove}`);
      const now = Date.now();
      const waited = Math.min(PLAY_STATS.soloIdleCapMs, now - (state.lastAt ?? now));
      this.storeBlackjack(userId, row.game_id, row.version + 1, { ...next, lastAt: now, playedMs: (state.playedMs ?? 0) + waited });
    });
    const view = blackjackView(row.game_id, row.version + 1, next, this.user(userId)!.balance);
    await this.leaderboardChanged();
    return ok(view);
  }

  // ───────── 블랙잭 테이블 ─────────

  private bjStub(tableId: string) {
    return this.env.BLACKJACK.get(this.env.BLACKJACK.idFromName(tableId));
  }

  blackjackRooms(): BlackjackRoomSummary[] {
    return this.bjTables.rooms(ROOM.listLimit);
  }

  private isBuyin(value: unknown): value is number {
    return (BLACKJACK_TABLE.buyins as readonly unknown[]).includes(value);
  }

  /** 착석 직전의 마지막 검사. 이 검사부터 칩을 옮길 때까지 await를 두지 않는다 */
  private bjTableProblem(userId: number, buyin: number): string | null {
    const user = this.user(userId);
    if (!user || this.banOf(userId) !== null) return "정지된 계정입니다";
    if (this.maintenance && !user.is_admin) return "서버 점검 중입니다";
    const elsewhere = this.playingElsewhere(userId);
    if (elsewhere) return elsewhere;
    return user.balance < buyin ? "잔고가 부족합니다" : null;
  }

  private async openBlackjackTable(
    userId: number,
    options: { mode: GameTableMode; buyin: number; bots: number; title: string; salt: string; passHash: string | null },
  ): Promise<Result<{ tableId: string }>> {
    const problem = this.bjTableProblem(userId, options.buyin);
    if (problem) return fail(409, problem);
    const tableId = randomHex(12);
    const entry = { userId, seatId: randomHex(12), name: this.user(userId)!.nickname, chips: options.buyin };
    this.ctx.storage.transactionSync(() => {
      this.bjTables.open(
        { table_id: tableId, mode: options.mode, title: options.title, host: entry.name, salt: options.salt, pass_hash: options.passHash },
        Date.now(),
      );
      this.bjTables.enter(entry.seatId, userId, tableId, options.buyin);
    });
    let created = false;
    try {
      created = await this.bjStub(tableId).create({
        id: tableId, mode: options.mode, title: options.title, botCount: options.bots, entry,
      });
    } catch (error) {
      console.error("블랙잭 테이블 생성 실패", error);
    }
    if (!created) {
      await this.blackjackTableClosed(tableId);
      return fail(500, "방을 만들지 못했습니다");
    }
    await this.leaderboardChanged();
    return ok({ tableId });
  }

  async startBlackjackAi(userId: number, options: { bots?: unknown; buyin?: unknown }): Promise<Result<{ tableId: string }>> {
    const { bots, buyin } = options;
    if (!this.isBuyin(buyin)) return fail(400, "가지고 앉을 칩이 잘못됐습니다");
    if (!Number.isInteger(bots) || (bots as number) < 1 || (bots as number) > BLACKJACK_TABLE.maxBots) {
      return fail(400, `AI는 1~${BLACKJACK_TABLE.maxBots}명입니다`);
    }
    return this.openBlackjackTable(userId, { mode: "ai", buyin, bots: bots as number, title: "AI 모드", salt: "", passHash: null });
  }

  async createBlackjackRoom(
    userId: number,
    options: { title?: unknown; password?: unknown; buyin?: unknown },
  ): Promise<Result<{ tableId: string }>> {
    const { buyin } = options;
    if (!this.isBuyin(buyin)) return fail(400, "가지고 앉을 칩이 잘못됐습니다");
    const settings = await this.newRoomSettings(userId, options.title, options.password);
    if (!settings.ok) return settings;
    return this.openBlackjackTable(userId, { mode: "room", buyin, bots: 0, ...settings.value });
  }

  async joinBlackjackRoom(
    userId: number,
    options: { tableId?: unknown; password?: unknown; buyin?: unknown },
  ): Promise<Result<{ tableId: string }>> {
    const { tableId, buyin } = options;
    const room = typeof tableId === "string" ? this.bjTables.table(tableId) : null;
    if (!room || room.mode !== "room") return this.roomGone();
    if (this.bjTables.tableOf(userId) === room.table_id) return ok({ tableId: room.table_id });
    if (!this.isBuyin(buyin)) return fail(400, "가지고 앉을 칩이 잘못됐습니다");
    const denied = await this.checkRoomPassword(userId, room, options.password, () => this.bjTables.table(room.table_id) !== null);
    if (denied) return denied;
    const problem = this.bjTableProblem(userId, buyin);
    if (problem) return fail(409, problem);
    const entry = { userId, seatId: randomHex(12), name: this.user(userId)!.nickname, chips: buyin };
    this.ctx.storage.transactionSync(() => this.bjTables.enter(entry.seatId, userId, room.table_id, buyin));
    let joined = false;
    try {
      joined = await this.bjStub(room.table_id).join(entry);
    } catch (error) {
      console.error("블랙잭 착석 실패", error);
    }
    if (!joined) {
      await this.blackjackCashOut(entry.seatId, entry.chips);
      return fail(409, "방이 가득 찼거나 닫히는 중입니다");
    }
    await this.leaderboardChanged();
    return ok({ tableId: room.table_id });
  }

  // 아래 넷은 블랙잭 테이블이 부른다. 같은 통지가 두 번 와도 칩은 한 번만 움직인다

  async blackjackCashOut(seatId: string, chips: number): Promise<void> {
    if (this.ctx.storage.transactionSync(() => this.bjTables.cashOut(seatId, chips))) await this.leaderboardChanged();
  }

  async blackjackStacks(stacks: { seatId: string; chips: number }[]): Promise<void> {
    this.ctx.storage.transactionSync(() => this.bjTables.stacks(stacks));
    await this.leaderboardChanged();
  }

  async blackjackTableClosed(tableId: string): Promise<void> {
    this.ctx.storage.transactionSync(() => this.bjTables.closed(tableId));
    await this.leaderboardChanged();
  }

  blackjackTableUpdated(tableId: string, host: string, players: number): void {
    this.bjTables.updated(tableId, host, players);
  }

  // ───────── 원카드 ─────────

  /** 원카드·블랙잭 방의 제목과 비밀번호 */
  private async newRoomSettings(
    userId: number,
    givenTitle: unknown,
    givenPassword: unknown,
  ): Promise<Result<{ title: string; salt: string; passHash: string | null }>> {
    const raw = typeof givenTitle === "string" ? givenTitle : "";
    const title = raw.replace(/[\p{C}\s]+/gu, " ").trim() || `${this.user(userId)!.nickname}의 방`;
    if (title.length > ROOM.titleMax) return fail(400, `방 제목은 ${ROOM.titleMax}자까지입니다`);
    const password = typeof givenPassword === "string" ? givenPassword : "";
    if (password && (password.length < ROOM.passwordMin || password.length > ROOM.passwordMax)) {
      return fail(400, `방 비밀번호는 ${ROOM.passwordMin}~${ROOM.passwordMax}자입니다 (비우면 공개 방)`);
    }
    const salt = randomHex(16);
    return ok({ title, salt, passHash: password ? await sha256Hex(`${salt}:${password}`) : null });
  }

  private oneCardStub(tableId: string) {
    return this.env.ONECARD.get(this.env.ONECARD.idFromName(tableId));
  }

  oneCardRooms(): OneCardRoomSummary[] {
    return this.oneCard.rooms(ROOM.listLimit);
  }

  /** 참가 직전의 마지막 검사. 이 검사부터 칩을 맡길 때까지 await를 두지 않는다 */
  private oneCardProblem(userId: number, stake: number): string | null {
    const user = this.user(userId);
    if (!user || this.banOf(userId) !== null) return "정지된 계정입니다";
    if (this.maintenance && !user.is_admin) return "서버 점검 중입니다";
    const elsewhere = this.playingElsewhere(userId);
    if (elsewhere) return elsewhere;
    if (user.balance < stake) return "잔고가 부족합니다";
    return null;
  }

  private async openOneCard(
    userId: number,
    options: { mode: OneCardMode; stake: number; bots: number; title: string; salt: string; passHash: string | null },
  ): Promise<Result<{ tableId: string }>> {
    const problem = this.oneCardProblem(userId, options.stake);
    if (problem) return fail(409, problem);
    const tableId = randomHex(12);
    const entry = { userId, seatId: randomHex(12), name: this.user(userId)!.nickname };
    this.ctx.storage.transactionSync(() => {
      this.oneCard.open(
        {
          table_id: tableId, mode: options.mode, title: options.title, host: entry.name, stake: options.stake,
          bots: options.bots, salt: options.salt, pass_hash: options.passHash,
        },
        Date.now(),
      );
      this.oneCard.enter(entry.seatId, userId, tableId);
    });
    let created = false;
    try {
      created = await this.oneCardStub(tableId).create({
        id: tableId, mode: options.mode, stake: options.stake, title: options.title, hostUserId: userId, botCount: options.bots, entry,
      });
    } catch (error) {
      console.error("원카드 방 생성 실패", error);
    }
    if (!created) {
      await this.oneCardAborted(tableId);
      return fail(500, "방을 만들지 못했습니다");
    }
    await this.leaderboardChanged();
    return ok({ tableId });
  }

  async startOneCardAi(userId: number, options: { stake?: unknown; bots?: unknown }): Promise<Result<{ tableId: string }>> {
    const { stake, bots } = options;
    if (!(ONECARD.stakes as readonly unknown[]).includes(stake)) return fail(400, "참가 칩이 잘못됐습니다");
    if (!Number.isInteger(bots) || (bots as number) < 1 || (bots as number) >= ONECARD.maxPlayers) {
      return fail(400, `AI는 1~${ONECARD.maxPlayers - 1}명입니다`);
    }
    return this.openOneCard(userId, {
      mode: "ai", stake: stake as number, bots: bots as number, title: "AI전", salt: "", passHash: null,
    });
  }

  async createOneCardRoom(
    userId: number,
    options: { title?: unknown; password?: unknown; stake?: unknown },
  ): Promise<Result<{ tableId: string }>> {
    const { stake } = options;
    if (!(ONECARD.stakes as readonly unknown[]).includes(stake)) return fail(400, "참가 칩이 잘못됐습니다");
    const settings = await this.newRoomSettings(userId, options.title, options.password);
    if (!settings.ok) return settings;
    return this.openOneCard(userId, { mode: "room", stake: stake as number, bots: 0, ...settings.value });
  }

  async joinOneCardRoom(userId: number, options: { tableId?: unknown; password?: unknown }): Promise<Result<{ tableId: string }>> {
    const { tableId } = options;
    const room = typeof tableId === "string" ? this.oneCard.game(tableId) : null;
    if (!room || room.mode !== "room") return this.roomGone();
    if (this.oneCard.tableOf(userId) === room.table_id) return ok({ tableId: room.table_id });
    const denied = await this.checkRoomPassword(userId, room, options.password, () => this.oneCard.game(room.table_id) !== null);
    if (denied) return denied;
    if (this.oneCard.game(room.table_id)?.started !== 0) return fail(409, "이미 시작한 방입니다");
    const problem = this.oneCardProblem(userId, room.stake);
    if (problem) return fail(409, problem);
    const entry = { userId, seatId: randomHex(12), name: this.user(userId)!.nickname };
    this.ctx.storage.transactionSync(() => this.oneCard.enter(entry.seatId, userId, room.table_id));
    let joined = false;
    try {
      joined = await this.oneCardStub(room.table_id).join(entry);
    } catch (error) {
      console.error("원카드 참가 실패", error);
    }
    if (!joined) {
      await this.oneCardLeft(entry.seatId, true);
      return fail(409, "방이 가득 찼거나 이미 시작했습니다");
    }
    await this.leaderboardChanged();
    return ok({ tableId: room.table_id });
  }

  // 아래 넷은 원카드 방이 부른다. 같은 통지가 두 번 와도 칩은 한 번만 움직인다

  async oneCardLeft(seatId: string, refund: boolean): Promise<void> {
    if (this.ctx.storage.transactionSync(() => this.oneCard.left(seatId, refund))) await this.leaderboardChanged();
  }

  async oneCardFinished(tableId: string, winnerSeatId: string | null): Promise<void> {
    this.ctx.storage.transactionSync(() => this.oneCard.finished(tableId, winnerSeatId));
    await this.leaderboardChanged();
  }

  async oneCardAborted(tableId: string): Promise<void> {
    this.ctx.storage.transactionSync(() => this.oneCard.aborted(tableId));
    await this.leaderboardChanged();
  }

  oneCardUpdated(tableId: string, host: string, started: boolean, players: number): void {
    this.oneCard.updated(tableId, host, started, players);
  }

  // ───────── 플레이 통계 ─────────

  playStats(): PlayStatsInfo {
    return this.stats.summary();
  }

  /** 원카드·블랙잭 테이블이 부른다 */
  reportPlay(key: string, game: PlayGame, ms: number, turns: number): void {
    this.ctx.storage.transactionSync(() => this.stats.addOnce(key, game, ms, turns, Date.now()));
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
    this.stats.prune(now - RECORDS.keepHandsMs);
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

  // ───────── 건의 사항 ─────────

  myFeedback(userId: number): MyFeedback[] {
    return this.feedback.mine(userId);
  }

  sendFeedback(userId: number, category: unknown, body: unknown): Result<null> {
    this.records.countRequests(0, 1);
    if (!FEEDBACK_CATEGORIES.includes(category as FeedbackCategory)) return fail(400, "종류가 잘못됐습니다");
    const text = cleanText(body);
    if (text.length < FEEDBACK.bodyMin || text.length > FEEDBACK.bodyMax) {
      return fail(400, `내용은 ${FEEDBACK.bodyMin}~${FEEDBACK.bodyMax}자로 적어 주세요`);
    }
    // 요청을 처리하는 사이에 정지·삭제됐을 수 있다
    if (!this.user(userId) || this.banOf(userId) !== null) return fail(403, "정지된 계정입니다");
    const now = Date.now();
    if (this.feedback.countSince(userId, dayStart(now)) >= FEEDBACK.perDay) {
      return fail(429, `건의는 하루 ${FEEDBACK.perDay}개까지 보낼 수 있습니다`);
    }
    this.feedback.add(userId, category as FeedbackCategory, text, now);
    return ok(null);
  }

  adminFeedback(done: boolean): AdminFeedback[] {
    return this.feedback.list(done);
  }

  adminUpdateFeedback(id: unknown, reply: unknown, done: unknown): Result<null> {
    const text = cleanText(reply);
    if (!Number.isInteger(id) || typeof done !== "boolean") return fail(400, "잘못된 요청입니다");
    if (text.length > FEEDBACK.replyMax) return fail(400, `답변은 ${FEEDBACK.replyMax}자까지입니다`);
    return this.feedback.update(id as number, text, done) ? ok(null) : fail(404, "없는 글입니다");
  }

  adminDeleteFeedback(id: unknown): Result<null> {
    return Number.isInteger(id) && this.feedback.remove(id as number) ? ok(null) : fail(404, "없는 글입니다");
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
      openFeedback: this.feedback.openCount(),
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
    await this.leaderboardChanged();
    return ok({ balance: this.user(user.id)!.balance });
  }

  // ───────── 유저 관리 ─────────

  adminUsers(query: string): AdminUser[] {
    const like = `%${query.trim().toLowerCase().slice(0, 12).replace(/[\\%_]/g, "\\$&")}%`;
    return this.sql
      .exec<{ id: number; nickname: string; balance: number; is_admin: number; created_at: number; chips: number | null; reason: string | null; hands: number | null }>(
        `SELECT u.id, u.nickname, u.balance, u.is_admin, u.created_at, s.chips, b.reason, st.hands
         FROM users u
         LEFT JOIN seats s ON s.user_id = u.id
         LEFT JOIN bans b ON b.user_id = u.id
         LEFT JOIN user_stats st ON st.user_id = u.id
         WHERE u.nick_key LIKE ? ESCAPE '\\' ORDER BY u.id DESC LIMIT ?`,
        like, ADMIN.userListLimit,
      )
      .toArray()
      .map((u) => ({
        id: u.id,
        nickname: u.nickname,
        balance: u.balance,
        tableChips: u.chips,
        isAdmin: u.is_admin === 1,
        banReason: u.reason,
        hands: u.hands ?? 0,
        createdAt: u.created_at,
      }));
  }

  /** 정지·삭제 대상. 자기 자신과 다른 관리자는 막을 수 없다 */
  private target(adminId: number, userId: unknown): Result<UserRow> {
    const user = Number.isInteger(userId) ? this.user(userId as number) : null;
    if (!user) return fail(404, "없는 사용자입니다");
    if (user.id === adminId) return fail(409, "자기 계정은 정지하거나 삭제할 수 없습니다");
    if (user.is_admin) return fail(409, "관리자 계정은 정지하거나 삭제할 수 없습니다");
    return ok(user);
  }

  /** 접속을 먼저 막고(await 없이), 앉아 있으면 테이블에서 내보낸다 */
  private async block(adminId: number, userId: number, reason: string): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "INSERT OR REPLACE INTO bans (user_id, reason, banned_by, created_at) VALUES (?, ?, ?, ?)",
        userId, reason, adminId, Date.now(),
      );
      this.sql.exec("DELETE FROM sessions WHERE user_id = ?", userId);
    });
    const seat = this.seatOf(userId);
    // 테이블에 상태가 없으면(비정상) 기록된 칩을 돌려주고 정리한다
    if (seat && !(await this.table(seat.table_id).kick(userId))) await this.cashOut(seat.seat_id, seat.chips);
    const oneCardId = this.oneCard.tableOf(userId);
    if (oneCardId && !(await this.oneCardStub(oneCardId).kick(userId))) await this.oneCardAborted(oneCardId);
    const bjId = this.bjTables.tableOf(userId);
    if (bjId && !(await this.bjStub(bjId).kick(userId))) await this.blackjackTableClosed(bjId);
    // 어느 방을 관전 중인지는 따로 적지 않으므로 모든 방에 알린다
    for (const t of this.allTables()) {
      if (t.mode !== "ai") await this.table(t.table_id).dropWatcher(userId, "banned");
    }
  }

  private async refreshLeaderboard(): Promise<void> {
    this.records.computeLeaderboard(Date.now());
    await this.leaderboardChanged();
  }

  async adminBan(adminId: number, userId: unknown, reason: unknown): Promise<Result<null>> {
    const found = this.target(adminId, userId);
    if (!found.ok) return found;
    const text = typeof reason === "string" ? reason.trim() : "";
    if (text.length > ADMIN.banReasonMax) return fail(400, `사유는 ${ADMIN.banReasonMax}자까지입니다`);
    await this.block(adminId, found.value.id, text);
    await this.refreshLeaderboard();
    return ok(null);
  }

  async adminUnban(userId: unknown): Promise<Result<null>> {
    if (!Number.isInteger(userId) || !this.one("DELETE FROM bans WHERE user_id = ? RETURNING user_id", userId)) {
      return fail(404, "정지된 계정이 아닙니다");
    }
    await this.refreshLeaderboard();
    return ok(null);
  }

  /** 되돌릴 수 없으므로 닉네임을 그대로 입력해야 한다 */
  async adminDeleteUser(adminId: number, userId: unknown, confirm: unknown): Promise<Result<null>> {
    const found = this.target(adminId, userId);
    if (!found.ok) return found;
    const user = found.value;
    if (confirm !== user.nickname) return fail(400, "확인용 닉네임이 일치하지 않습니다");
    await this.block(adminId, user.id, this.banOf(user.id) ?? "삭제 처리 중");
    // 내보내는 사이에 같은 계정의 삭제가 먼저 끝났을 수 있다
    if (!this.user(user.id)) return ok(null);
    this.ctx.storage.transactionSync(() => {
      this.records.deleteUser(user.id, user.nickname);
      // 착석 기록을 지우면 나중에 도착하는 칩 반환은 아무 일도 하지 않는다
      for (const table of ["seats", "sessions", "ledger", "bans", "feedback", "job_shifts", "blackjack_games", "onecard_seats", "bj_seats"]) {
        this.sql.exec(`DELETE FROM ${table} WHERE user_id = ?`, user.id);
      }
      for (const key of [user.nickname.toLowerCase(), `#admin:${user.id}`, `#room:${user.id}`]) {
        this.sql.exec("DELETE FROM login_failures WHERE nick_key = ?", key);
      }
      this.sql.exec("DELETE FROM users WHERE id = ?", user.id);
    });
    await this.refreshLeaderboard();
    return ok(null);
  }

  /** 읽기 전용. 비밀값은 설정 여부만 알려준다 */
  adminSystem(): SystemInfo {
    const count = (query: string, ...args: unknown[]) => this.one<{ n: number }>(query, ...args)!.n.toLocaleString("ko-KR");
    const secret = (this.env as Env & { ADMIN_KEY?: string }).ADMIN_KEY;
    const sec = (ms: number) => `${ms / 1000}초`;
    const num = (n: number) => n.toLocaleString("ko-KR");
    const usage = this.records.usageToday();
    return {
      sections: [
        {
          title: "서버",
          rows: [
            ["서버 시각 (한국)", new Date(Date.now() + RECORDS.utcOffsetMs).toISOString().slice(0, 19).replace("T", " ")],
            ["클라이언트 버전 (최신 / 최소)", `${CLIENT_VERSION} / ${MIN_CLIENT_VERSION}`],
            ["점검 모드", this.maintenance ? "켜짐" : "꺼짐"],
            ["관리자 키", secret && secret.length >= 12 ? "설정됨" : "설정 안 됨"],
            ["DB 크기", `${(this.sql.databaseSize / 1024).toFixed(0)} KB`],
            ["오늘 요청 추정 (Worker / DO)", `${num(usage.worker)} / ${num(usage.durable)}`],
          ],
        },
        {
          title: "데이터",
          rows: [
            ["가입자", count("SELECT COUNT(*) AS n FROM users")],
            ["관리자", count("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1")],
            ["정지된 계정", count("SELECT COUNT(*) AS n FROM bans")],
            ["유효한 로그인 세션", count("SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?", Date.now())],
            ["테이블 (AI / 방)", `${count("SELECT COUNT(*) AS n FROM tables WHERE mode = 'ai'")} / ${count("SELECT COUNT(*) AS n FROM tables WHERE mode <> 'ai'")}`],
            ["앉아 있는 유저", count("SELECT COUNT(*) AS n FROM seats")],
            ["저장된 핸드", count("SELECT COUNT(*) AS n FROM hands")],
            ["건의 (미처리 / 전체)", `${count("SELECT COUNT(*) AS n FROM feedback WHERE done = 0")} / ${count("SELECT COUNT(*) AS n FROM feedback")}`],
            ["칩 이동 기록", count("SELECT COUNT(*) AS n FROM ledger")],
          ],
        },
        {
          title: "플레이 통계 (사람 기준)",
          rows: this.stats.summary().games.map((g): [string, string] => [
            { holdem: "홀덤", blackjack: "블랙잭", onecard: "원카드" }[g.game],
            `${(g.ms / 3_600_000).toFixed(1)}시간 / ${num(g.turns)}턴`,
          ]),
        },
        {
          title: "게임 규칙",
          rows: [
            ["블라인드", BLIND_LEVELS.map((l) => `${l.sb}/${l.bb}`).join(", ")],
            ["바이인", `빅 블라인드의 ${BUYIN_MIN_BB}~${BUYIN_MAX_BB}배`],
            ["테이블 최대 인원", `${MAX_SEATS}명`],
            ["행동 시간 / 타임뱅크", `${sec(TIMING.actionMs)} / ${sec(TIMING.timebankMaxMs)}`],
            ["핸드마다 타임뱅크 충전", sec(TIMING.timebankRechargeMs)],
            ["방 차례 시간 선택지", ROOM.turnSecondsOptions.map((s) => `${s}초`).join(", ")],
            ["방당 최대 관전", `${ROOM.maxSpectators}명`],
            ["연결 끊김 자리 유지", sec(TIMING.disconnectGraceMs)],
            ["자리 비움 퇴장", `${TIMING.sitOutKickMs / 60_000}분`],
            ["방 AI 최대 / 시작 최소 인원", `${ROOM.maxBots}명 / ${ROOM.minPlayers}명`],
            ["AI 대전 AI 최대", `${BOT.maxInAiMode}명`],
          ],
        },
        {
          title: "칩·계정",
          rows: [
            ["시작 칩 / 출석 칩", `${num(CHIPS.start)} / ${num(CHIPS.daily)}`],
            ["원카드", `참가 ${ONECARD.stakes.map(num).join("/")}, ${ONECARD.minPlayers}~${ONECARD.maxPlayers}명`],
            ["블랙잭", `베팅 ${num(BLACKJACK.minBet)}~${num(BLACKJACK.maxBet)}, 블랙잭 3:2, 딜러는 ${BLACKJACK.dealerStandsOn}부터 멈춤, 스플릿 최대 ${BLACKJACK.maxHands}핸드, 인슈어런스 2:1, 서렌더 절반 반환`],
            ["알바", `청소 1번에 ${num(JOB.reward)} (횟수 제한 없음, 최소 ${sec(JOB.minMs)})`],
            ["로그인 유지", `${AUTH.sessionMs / 86_400_000}일`],
            ["로그인 잠금", `${AUTH.loginMaxFailures}회 실패 시 ${AUTH.loginLockMs / 60_000}분`],
            ["핸드 기록 보관", `${RECORDS.keepHandsMs / 86_400_000}일`],
            ["리더보드 갱신 간격", sec(RECORDS.leaderboardIntervalMs)],
          ],
        },
      ],
    };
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
      // 원카드는 판이 짧아 바로 닫고 맡긴 칩을 돌려준다
      for (const id of this.oneCard.allIds()) {
        if (!(await this.oneCardStub(id).close("maintenance"))) await this.oneCardAborted(id);
      }
      // 블랙잭 테이블도 끝나지 않은 판의 칩까지 돌려주고 닫는다
      for (const id of this.bjTables.allIds()) {
        if (!(await this.bjStub(id).close("maintenance"))) await this.blackjackTableClosed(id);
      }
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
    // 요청을 처리하는 사이에 정지·삭제됐을 수 있다. 착석 직전의 이 검사가 마지막 문이다
    if (!this.user(userId) || this.banOf(userId) !== null) return "정지된 계정입니다";
    if (this.maintenance && !this.user(userId)!.is_admin) return "서버 점검 중입니다";
    const range = buyinRange(level);
    if (!Number.isInteger(buyin) || buyin < range.min || buyin > range.max) {
      return `바이인은 ${range.min}~${range.max} 사이여야 합니다`;
    }
    const elsewhere = this.playingElsewhere(userId);
    if (elsewhere) return elsewhere;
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
    await this.leaderboardChanged();
  }

  /** 앉은 채로 테이블 칩 일부를 잔고로 옮긴다. 같은 판의 요청이 다시 와도 한 번만 지급한다 */
  async bankExcess(seatId: string, chips: number, handNo: number): Promise<void> {
    const moved = this.ctx.storage.transactionSync(() => {
      const seat = this.one<SeatRow>("SELECT * FROM seats WHERE seat_id = ?", seatId);
      if (!seat) return false;
      const reason = `excess:${handNo}`;
      if (this.one("SELECT id FROM ledger WHERE user_id = ? AND table_id = ? AND reason = ?", seat.user_id, seat.table_id, reason)) {
        return false;
      }
      this.sql.exec("UPDATE seats SET chips = chips - ? WHERE seat_id = ?", chips, seatId);
      this.moveChips(seat.user_id, chips, reason, seat.table_id);
      return true;
    });
    if (moved) await this.leaderboardChanged();
  }

  async reportHand(received: HandReport, requests: number): Promise<void> {
    const gone = received.players.filter((p) => !this.user(p.userId));
    const report: HandReport = gone.length
      ? {
          ...received,
          players: received.players.filter((p) => !gone.includes(p)),
          history: {
            ...received.history,
            seats: received.history.seats.map((s) => (gone.some((p) => p.seat === s.seat) ? { ...s, name: ADMIN.deletedName } : s)),
          },
        }
      : received;
    const added = this.ctx.storage.transactionSync(() => {
      if (!this.records.addHand(report)) return false;
      if (received.play) this.stats.add("holdem", received.play.ms, received.play.turns);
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
        "INSERT INTO rooms (table_id, title, host, salt, pass_hash, turn_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        tableId, room.title, human.name, room.salt, room.passHash, room.turnSeconds ?? ROOM.turnSecondsDefault, Date.now(),
      );
    }
    try {
      const created = await this.table(tableId).create({
        id: tableId, mode, level, difficulty, humans: [human], bots,
        room: room && { title: room.title, locked: room.locked, hostUserId: room.hostUserId, turnSeconds: room.turnSeconds },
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
      .exec<{ table_id: string; title: string; host: string; level: number; locked: number; started: number; humans: number; bots: number; turn_seconds: number }>(
        `SELECT r.table_id, r.title, r.host, t.level, r.pass_hash IS NOT NULL AS locked, r.started, r.bots, r.turn_seconds, COUNT(s.seat_id) AS humans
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
        turnSeconds: r.turn_seconds,
      }));
  }

  async createRoom(
    userId: number,
    options: { title?: unknown; password?: unknown; level?: unknown; buyin?: unknown; turnSeconds?: unknown },
  ): Promise<Result<{ tableId: string }>> {
    const { level, buyin } = options;
    if (!isLevel(level)) return fail(400, "블라인드 단계가 잘못됐습니다");
    const turnSeconds = options.turnSeconds ?? ROOM.turnSecondsDefault;
    if (!(ROOM.turnSecondsOptions as readonly unknown[]).includes(turnSeconds)) return fail(400, "차례 제한 시간이 잘못됐습니다");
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
      title, locked: passHash !== null, hostUserId: userId, turnSeconds: turnSeconds as number, salt, passHash,
    });
    return ok({ tableId });
  }

  private findRoom(tableId: unknown) {
    return typeof tableId === "string"
      ? this.one<RoomRow & { level: number }>(
          "SELECT r.table_id, r.title, r.salt, r.pass_hash, t.level FROM rooms r JOIN tables t ON t.table_id = r.table_id WHERE r.table_id = ?",
          tableId,
        )
      : null;
  }

  private roomGone() {
    return fail(404, "없어진 방입니다. 목록을 새로고침하세요");
  }

  /** 들어가도 되면 null. 해시를 계산한 뒤에도 방이 남아 있는지 확인한다 */
  private async checkRoomPassword(
    userId: number,
    room: Pick<RoomRow, "table_id" | "salt" | "pass_hash">,
    given: unknown,
    stillOpen: () => boolean = () => !!this.findRoom(room.table_id),
  ) {
    if (room.pass_hash === null) return null;
    const lockKey = `#room:${userId}`;
    if (!this.countAttempt(lockKey)) return fail(429, "비밀번호 시도가 너무 많습니다. 잠시 후 다시 시도하세요");
    const password = typeof given === "string" ? given.slice(0, ROOM.passwordMax + 1) : "";
    if (!safeEqual(await sha256Hex(`${room.salt}:${password}`), room.pass_hash)) return fail(403, "방 비밀번호가 맞지 않습니다");
    this.sql.exec("DELETE FROM login_failures WHERE nick_key = ?", lockKey);
    return stillOpen() ? null : this.roomGone();
  }

  /** 관전은 모두의 패를 보므로, 어느 테이블이든 앉아 있는 동안에는 허락하지 않는다 */
  async watchRoom(userId: number, options: { tableId?: unknown; password?: unknown }): Promise<Result<{ tableId: string }>> {
    const room = this.findRoom(options.tableId);
    if (!room) return this.roomGone();
    const seated = () => fail(409, "게임에 앉아 있는 동안에는 관전할 수 없습니다");
    if (this.seatOf(userId)) return seated();
    const denied = await this.checkRoomPassword(userId, room, options.password);
    if (denied) return denied;
    if (this.seatOf(userId)) return seated();
    // 요청을 처리하는 사이에 정지·삭제됐을 수 있다
    if (!this.user(userId) || this.banOf(userId) !== null) return fail(403, "정지된 계정입니다");
    if (!(await this.table(room.table_id).allowWatcher(userId, this.user(userId)!.nickname))) {
      return fail(409, "관전 인원이 가득 찼거나 방이 닫히는 중입니다");
    }
    return ok({ tableId: room.table_id });
  }

  async joinRoom(
    userId: number,
    options: { tableId?: unknown; password?: unknown; buyin?: unknown },
  ): Promise<Result<{ tableId: string }>> {
    const { tableId, buyin } = options;
    const room = this.findRoom(tableId);
    if (!room) return this.roomGone();
    // 이미 이 방에 앉아 있으면 그대로 들여보낸다
    if (this.seatOf(userId)?.table_id === room.table_id) return ok({ tableId: room.table_id });

    const denied = await this.checkRoomPassword(userId, room, options.password);
    if (denied) return denied;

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
