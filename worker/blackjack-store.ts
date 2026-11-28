/**
 * 블랙잭 테이블의 참가 기록과 칩 이동. Lobby의 SQLite를 쓴다.
 * 모든 함수는 await 없이 끝나며, 칩을 옮기는 함수는 transaction 안에서 부른다.
 * 참가 기록이 있을 때만 지급하므로 같은 통지가 두 번 와도 한 번만 지급한다.
 */
import type { BlackjackRoomSummary, GameTableMode } from "../shared/protocol.ts";
import type { MoveChips } from "./onecard-store.ts";

export type BlackjackTableRow = {
  table_id: string;
  mode: GameTableMode;
  title: string;
  host: string;
  salt: string;
  pass_hash: string | null;
  players: number;
};

type SeatRow = { seat_id: string; user_id: number; table_id: string; chips: number };

export class BlackjackStore {
  private sql: SqlStorage;
  private move: MoveChips;

  constructor(sql: SqlStorage, move: MoveChips) {
    this.sql = sql;
    this.move = move;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS bj_tables (
        table_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        title TEXT NOT NULL,
        host TEXT NOT NULL,
        salt TEXT NOT NULL,
        pass_hash TEXT,
        players INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bj_seats (
        seat_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE,
        table_id TEXT NOT NULL,
        chips INTEGER NOT NULL
      );
    `);
  }

  table(tableId: string): BlackjackTableRow | null {
    return this.sql.exec<BlackjackTableRow>("SELECT * FROM bj_tables WHERE table_id = ?", tableId).toArray()[0] ?? null;
  }

  allIds(): string[] {
    return this.sql.exec<{ table_id: string }>("SELECT table_id FROM bj_tables").toArray().map((r) => r.table_id);
  }

  /** 앉아 있는 테이블 */
  tableOf(userId: number): string | null {
    return this.sql.exec<{ table_id: string }>("SELECT table_id FROM bj_seats WHERE user_id = ?", userId).toArray()[0]?.table_id ?? null;
  }

  open(table: Omit<BlackjackTableRow, "players">, now: number): void {
    this.sql.exec(
      "INSERT INTO bj_tables (table_id, mode, title, host, salt, pass_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      table.table_id, table.mode, table.title, table.host, table.salt, table.pass_hash, now,
    );
  }

  /** 잔고에서 테이블로 */
  enter(seatId: string, userId: number, tableId: string, chips: number): void {
    this.move(userId, -chips, "bj-buyin", tableId);
    this.sql.exec("INSERT INTO bj_seats (seat_id, user_id, table_id, chips) VALUES (?, ?, ?, ?)", seatId, userId, tableId, chips);
  }

  /** 테이블에서 잔고로 */
  cashOut(seatId: string, chips: number): boolean {
    const seat = this.sql.exec<SeatRow>("DELETE FROM bj_seats WHERE seat_id = ? RETURNING *", seatId).toArray()[0];
    if (!seat) return false;
    if (chips > 0) this.move(seat.user_id, chips, "bj-cashout", seat.table_id);
    return true;
  }

  stacks(stacks: { seatId: string; chips: number }[]): void {
    for (const s of stacks) this.sql.exec("UPDATE bj_seats SET chips = ? WHERE seat_id = ?", s.chips, s.seatId);
  }

  /** 방을 지운다. 정상 종료라면 남은 참가 기록이 없고, 남아 있으면 마지막으로 알려진 칩을 돌려준다 */
  closed(tableId: string): void {
    for (const seat of this.sql.exec<SeatRow>("SELECT * FROM bj_seats WHERE table_id = ?", tableId).toArray()) {
      this.cashOut(seat.seat_id, seat.chips);
    }
    this.sql.exec("DELETE FROM bj_tables WHERE table_id = ?", tableId);
  }

  updated(tableId: string, host: string, players: number): void {
    this.sql.exec("UPDATE bj_tables SET host = ?, players = ? WHERE table_id = ?", host, players, tableId);
  }

  rooms(limit: number): BlackjackRoomSummary[] {
    return this.sql
      .exec<BlackjackTableRow>("SELECT * FROM bj_tables WHERE mode = 'room' ORDER BY created_at DESC LIMIT ?", limit)
      .toArray()
      .map((r) => ({ tableId: r.table_id, title: r.title, host: r.host, locked: r.pass_hash !== null, players: r.players }));
  }
}
