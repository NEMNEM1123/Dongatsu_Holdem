/** 핸드 기록, 개인 통계, 리더보드. Lobby의 SQLite를 사용한다. */
import type { HandDetail, Leaderboard, MyRecords, RankRow, TableMode, UsageEstimate } from "../shared/protocol.ts";
import { ADMIN, RECORDS } from "../shared/rules.ts";
import type { HandReport } from "./room.ts";

const DAY_MS = 24 * 60 * 60_000;

/** 한국 시간 기준 날짜 "2026-11-27" */
export const dayOf = (time: number): string => new Date(time + RECORDS.utcOffsetMs).toISOString().slice(0, 10);

/** 그 주의 월요일 */
export function weekStartOf(time: number): string {
  const weekday = new Date(time + RECORDS.utcOffsetMs).getUTCDay();
  return dayOf(time - ((weekday + 6) % 7) * DAY_MS);
}

/** 한국 시간으로 오늘 0시 */
export const dayStart = (time: number): number =>
  Math.floor((time + RECORDS.utcOffsetMs) / DAY_MS) * DAY_MS - RECORDS.utcOffsetMs;

export const nextMidnight = (time: number): number =>
  Math.floor((time + RECORDS.utcOffsetMs) / DAY_MS + 1) * DAY_MS - RECORDS.utcOffsetMs;

export class Records {
  private sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS hands (
        key TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        level INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS hands_time ON hands (ended_at);
      CREATE TABLE IF NOT EXISTS hand_players (
        user_id INTEGER NOT NULL,
        key TEXT NOT NULL,
        net INTEGER NOT NULL,
        pot_won INTEGER NOT NULL,
        hand_name TEXT,
        ended_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, key)
      );
      CREATE INDEX IF NOT EXISTS hand_players_recent ON hand_players (user_id, ended_at);
      CREATE TABLE IF NOT EXISTS user_stats (
        user_id INTEGER PRIMARY KEY,
        hands INTEGER NOT NULL DEFAULT 0,
        wins INTEGER NOT NULL DEFAULT 0,
        best_pot INTEGER NOT NULL DEFAULT 0,
        best_score INTEGER NOT NULL DEFAULT 0,
        best_name TEXT
      );
      CREATE TABLE IF NOT EXISTS daily_profit (
        user_id INTEGER NOT NULL,
        day TEXT NOT NULL,
        net INTEGER NOT NULL,
        PRIMARY KEY (user_id, day)
      );
      CREATE INDEX IF NOT EXISTS daily_profit_day ON daily_profit (day);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, worker INTEGER NOT NULL, durable INTEGER NOT NULL);
    `);
  }

  get(key: string): string | null {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0];
    return row?.value ?? null;
  }

  set(key: string, value: string): void {
    this.sql.exec("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, value);
  }

  /** 같은 핸드를 두 번 받으면 false. transaction 안에서 부른다. */
  addHand(report: HandReport): boolean {
    if (this.sql.exec("SELECT 1 FROM hands WHERE key = ?", report.key).toArray().length) return false;
    this.sql.exec(
      "INSERT INTO hands (key, mode, level, ended_at, data) VALUES (?, ?, ?, ?, ?)",
      report.key, report.mode, report.level, report.endedAt, JSON.stringify(report.history),
    );
    const day = dayOf(report.endedAt);
    for (const p of report.players) {
      this.sql.exec(
        "INSERT INTO hand_players (user_id, key, net, pot_won, hand_name, ended_at) VALUES (?, ?, ?, ?, ?, ?)",
        p.userId, report.key, p.net, p.potWon, p.hand?.name ?? null, report.endedAt,
      );
      this.sql.exec("INSERT OR IGNORE INTO user_stats (user_id) VALUES (?)", p.userId);
      this.sql.exec(
        "UPDATE user_stats SET hands = hands + 1, wins = wins + ?, best_pot = MAX(best_pot, ?) WHERE user_id = ?",
        p.won ? 1 : 0, p.potWon, p.userId,
      );
      if (p.hand) {
        this.sql.exec(
          "UPDATE user_stats SET best_score = ?, best_name = ? WHERE user_id = ? AND best_score < ?",
          p.hand.score, p.hand.name, p.userId, p.hand.score,
        );
      }
      this.sql.exec(
        `INSERT INTO daily_profit (user_id, day, net) VALUES (?, ?, ?)
         ON CONFLICT (user_id, day) DO UPDATE SET net = net + excluded.net`,
        p.userId, day, p.net,
      );
    }
    return true;
  }

  mine(userId: number, now: number): MyRecords {
    const stats = this.sql
      .exec<{ hands: number; wins: number; best_pot: number; best_name: string | null }>(
        "SELECT hands, wins, best_pot, best_name FROM user_stats WHERE user_id = ?", userId,
      )
      .toArray()[0];
    const profitSince = (day: string): number =>
      this.sql
        .exec<{ total: number }>(
          "SELECT COALESCE(SUM(net), 0) AS total FROM daily_profit WHERE user_id = ? AND day >= ?", userId, day,
        )
        .one().total;
    const recent = this.sql
      .exec<{ key: string; mode: TableMode; level: number; net: number; pot_won: number; hand_name: string | null; ended_at: number }>(
        `SELECT p.key, h.mode, h.level, p.net, p.pot_won, p.hand_name, p.ended_at
         FROM hand_players p JOIN hands h ON h.key = p.key
         WHERE p.user_id = ? ORDER BY p.ended_at DESC LIMIT ?`,
        userId, RECORDS.recentHands,
      )
      .toArray();
    return {
      hands: stats?.hands ?? 0,
      wins: stats?.wins ?? 0,
      bestPot: stats?.best_pot ?? 0,
      bestHand: stats?.best_name ?? null,
      profit: { today: profitSince(dayOf(now)), week: profitSince(weekStartOf(now)), all: profitSince("") },
      recent: recent.map((r) => ({
        key: r.key, mode: r.mode, level: r.level, net: r.net, potWon: r.pot_won, handName: r.hand_name, endedAt: r.ended_at,
      })),
    };
  }

  /** 참여한 핸드만 볼 수 있다. 저장된 내용에는 공개된 카드만 있다. */
  hand(userId: number, key: string): HandDetail | null {
    const row = this.sql
      .exec<{ data: string; ended_at: number }>(
        `SELECT h.data, h.ended_at FROM hands h JOIN hand_players p ON p.key = h.key
         WHERE h.key = ? AND p.user_id = ?`,
        key, userId,
      )
      .toArray()[0];
    return row ? { ...(JSON.parse(row.data) as Omit<HandDetail, "endedAt">), endedAt: row.ended_at } : null;
  }

  /** 순위를 계산해 저장한다. 읽을 때는 저장본만 돌려준다. */
  computeLeaderboard(now: number): void {
    const chips = this.sql
      .exec<{ nickname: string; value: number }>(
        `SELECT u.nickname, u.balance + COALESCE(s.chips, 0) + COALESCE(b.bet, 0) + COALESCE(o.stake, 0) + COALESCE(t.chips, 0) AS value
         FROM users u LEFT JOIN seats s ON s.user_id = u.id LEFT JOIN blackjack_games b ON b.user_id = u.id
         LEFT JOIN onecard_seats o ON o.user_id = u.id LEFT JOIN bj_seats t ON t.user_id = u.id
         WHERE u.id NOT IN (SELECT user_id FROM bans)
         ORDER BY value DESC, u.id LIMIT ?`,
        RECORDS.leaderboardSize,
      )
      .toArray();
    const profit = (since: string): RankRow[] =>
      this.sql
        .exec<{ nickname: string; value: number }>(
          `SELECT u.nickname, SUM(d.net) AS value FROM daily_profit d JOIN users u ON u.id = d.user_id
           WHERE d.day >= ? AND u.id NOT IN (SELECT user_id FROM bans) GROUP BY d.user_id ORDER BY value DESC, u.id LIMIT ?`,
          since, RECORDS.leaderboardSize,
        )
        .toArray();
    const board: Leaderboard = {
      computedAt: now,
      chips,
      today: profit(dayOf(now)),
      week: profit(weekStartOf(now)),
      all: profit(""),
    };
    this.set("leaderboard", JSON.stringify(board));
  }

  leaderboard(): Leaderboard {
    const saved = this.get("leaderboard");
    return saved ? (JSON.parse(saved) as Leaderboard) : { computedAt: 0, chips: [], today: [], week: [], all: [] };
  }

  /** 개인 기록을 지우고, 함께 플레이한 사람의 핸드 기록에 남은 이름은 가린다. transaction 안에서 부른다. */
  deleteUser(userId: number, nickname: string): void {
    const hands = this.sql
      .exec<{ key: string; data: string }>(
        "SELECT h.key, h.data FROM hands h JOIN hand_players p ON p.key = h.key WHERE p.user_id = ?", userId,
      )
      .toArray();
    for (const hand of hands) {
      const data = JSON.parse(hand.data) as Pick<HandDetail, "seats">;
      for (const seat of data.seats) if (seat.name === nickname) seat.name = ADMIN.deletedName;
      this.sql.exec("UPDATE hands SET data = ? WHERE key = ?", JSON.stringify(data), hand.key);
    }
    for (const table of ["hand_players", "user_stats", "daily_profit"]) {
      this.sql.exec(`DELETE FROM ${table} WHERE user_id = ?`, userId);
    }
  }

  prune(now: number): void {
    const before = now - RECORDS.keepHandsMs;
    this.sql.exec("DELETE FROM hand_players WHERE ended_at < ?", before);
    this.sql.exec("DELETE FROM hands WHERE ended_at < ?", before);
  }

  countRequests(worker: number, durable: number): void {
    this.sql.exec(
      `INSERT INTO usage (day, worker, durable) VALUES (?, ?, ?)
       ON CONFLICT (day) DO UPDATE SET worker = worker + excluded.worker, durable = durable + excluded.durable`,
      dayOf(Date.now()), worker, durable,
    );
  }

  /** Cloudflare의 하루 집계는 UTC 기준이라 실제 대시보드와는 차이가 있다 */
  usageToday(): UsageEstimate {
    const row = this.sql
      .exec<{ worker: number; durable: number }>("SELECT worker, durable FROM usage WHERE day = ?", dayOf(Date.now()))
      .toArray()[0];
    return { worker: row?.worker ?? 0, durable: row?.durable ?? 0 };
  }
}
