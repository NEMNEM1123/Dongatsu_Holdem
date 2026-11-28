/**
 * 게임별 서버 전체 플레이 시간과 턴 수. Lobby의 SQLite를 쓴다.
 * 시간은 사람 한 명당 계산한다(4명이 1시간 하면 4시간). AI의 시간과 턴은 세지 않는다.
 * 누구의 것인지는 남기지 않으므로 계정을 지워도 합계는 그대로다.
 */
import { PLAY_GAMES, type PlayGame, type PlayStatsInfo } from "../shared/protocol.ts";

export class PlayStats {
  private sql: SqlStorage;

  constructor(sql: SqlStorage, now: number) {
    this.sql = sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS play_stats (
        game TEXT PRIMARY KEY,
        ms INTEGER NOT NULL,
        turns INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS play_keys (key TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS play_since (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL);
    `);
    sql.exec("INSERT OR IGNORE INTO play_since (id, at) VALUES (1, ?)", now);
  }

  add(game: PlayGame, ms: number, turns: number): void {
    this.sql.exec(
      `INSERT INTO play_stats (game, ms, turns) VALUES (?, ?, ?)
       ON CONFLICT (game) DO UPDATE SET ms = ms + excluded.ms, turns = turns + excluded.turns`,
      game, Math.max(0, Math.round(ms)), Math.max(0, turns),
    );
  }

  /** 방의 통지는 다시 올 수 있어 같은 key는 한 번만 더한다. transaction 안에서 부른다 */
  addOnce(key: string, game: PlayGame, ms: number, turns: number, now: number): void {
    if (!this.sql.exec("INSERT OR IGNORE INTO play_keys (key, at) VALUES (?, ?) RETURNING key", key, now).toArray().length) return;
    this.add(game, ms, turns);
  }

  prune(before: number): void {
    this.sql.exec("DELETE FROM play_keys WHERE at < ?", before);
  }

  summary(): PlayStatsInfo {
    const rows = this.sql.exec<{ game: string; ms: number; turns: number }>("SELECT game, ms, turns FROM play_stats").toArray();
    return {
      since: this.sql.exec<{ at: number }>("SELECT at FROM play_since").one().at,
      games: PLAY_GAMES.map((game) => {
        const row = rows.find((r) => r.game === game);
        return { game, ms: row?.ms ?? 0, turns: row?.turns ?? 0 };
      }),
    };
  }
}
