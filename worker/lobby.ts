import { DurableObject } from "cloudflare:workers";
import type { MeInfo } from "../shared/protocol.ts";
import { AUTH, CHIPS } from "../shared/rules.ts";
import { hashPassword, randomHex, safeEqual, sha256Hex } from "./crypto.ts";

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

export interface AuthUser {
  id: number;
  nickname: string;
  isAdmin: boolean;
}

export class Lobby extends DurableObject<Env> {
  private sql: SqlStorage;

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
    return {
      id: user.id,
      nickname: user.nickname,
      balance: user.balance,
      isAdmin: user.is_admin === 1,
    };
  }
}
