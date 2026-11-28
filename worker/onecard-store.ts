/**
 * 원카드 참가 기록과 칩 정산. Lobby의 SQLite를 쓴다.
 * 모든 함수는 await 없이 끝나며, 칩을 옮기는 함수는 transaction 안에서 부른다.
 * 참가 기록이 있을 때만 지급하므로 같은 통지가 두 번 와도 한 번만 지급한다.
 */
import type { OneCardMode, OneCardRoomSummary } from "../shared/protocol.ts";
import { ONECARD } from "../shared/rules.ts";

export type MoveChips = (userId: number, delta: number, reason: string, tableId: string) => void;

export type OneCardGameRow = {
  table_id: string;
  mode: OneCardMode;
  title: string;
  host: string;
  stake: number;
  bots: number;
  salt: string;
  pass_hash: string | null;
  started: number;
  players: number;
  /** 맡긴 칩의 합 */
  pot: number;
};

type SeatRow = { seat_id: string; user_id: number; table_id: string };

export class OneCardStore {
  private sql: SqlStorage;
  private move: MoveChips;

  constructor(sql: SqlStorage, move: MoveChips) {
    this.sql = sql;
    this.move = move;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS onecard_games (
        table_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        title TEXT NOT NULL,
        host TEXT NOT NULL,
        stake INTEGER NOT NULL,
        bots INTEGER NOT NULL,
        salt TEXT NOT NULL,
        pass_hash TEXT,
        started INTEGER NOT NULL DEFAULT 0,
        players INTEGER NOT NULL DEFAULT 1,
        pot INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS onecard_seats (
        seat_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE,
        table_id TEXT NOT NULL,
        stake INTEGER NOT NULL
      );
    `);
  }

  game(tableId: string): OneCardGameRow | null {
    return this.sql.exec<OneCardGameRow>("SELECT * FROM onecard_games WHERE table_id = ?", tableId).toArray()[0] ?? null;
  }

  allIds(): string[] {
    return this.sql.exec<{ table_id: string }>("SELECT table_id FROM onecard_games").toArray().map((r) => r.table_id);
  }

  /** 앉아 있는 방 */
  tableOf(userId: number): string | null {
    return this.sql.exec<{ table_id: string }>("SELECT table_id FROM onecard_seats WHERE user_id = ?", userId).toArray()[0]?.table_id ?? null;
  }

  open(game: Omit<OneCardGameRow, "started" | "players" | "pot">, now: number): void {
    this.sql.exec(
      `INSERT INTO onecard_games (table_id, mode, title, host, stake, bots, salt, pass_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      game.table_id, game.mode, game.title, game.host, game.stake, game.bots, game.salt, game.pass_hash, now,
    );
  }

  /** 칩을 맡기고 참가한다 */
  enter(seatId: string, userId: number, tableId: string): void {
    const { stake } = this.game(tableId)!;
    this.move(userId, -stake, "onecard-stake", tableId);
    this.sql.exec("INSERT INTO onecard_seats (seat_id, user_id, table_id, stake) VALUES (?, ?, ?, ?)", seatId, userId, tableId, stake);
    this.sql.exec("UPDATE onecard_games SET pot = pot + ? WHERE table_id = ?", stake, tableId);
  }

  /** 판이 끝나기 전에 빠진다. refund가 아니면 맡긴 칩은 상금에 남는다 */
  left(seatId: string, refund: boolean): boolean {
    const seat = this.sql
      .exec<SeatRow & { stake: number }>("DELETE FROM onecard_seats WHERE seat_id = ? RETURNING *", seatId)
      .toArray()[0];
    if (!seat || !refund) return false;
    this.move(seat.user_id, seat.stake, "onecard-refund", seat.table_id);
    this.sql.exec("UPDATE onecard_games SET pot = pot - ? WHERE table_id = ?", seat.stake, seat.table_id);
    return true;
  }

  /** 승자에게 지급하고 방을 지운다. 방 게임은 모인 칩 전부, AI전은 정해진 배수 */
  finished(tableId: string, winnerSeatId: string | null): void {
    const game = this.game(tableId);
    if (!game) return;
    const winner = winnerSeatId
      ? this.sql.exec<SeatRow>("SELECT * FROM onecard_seats WHERE seat_id = ? AND table_id = ?", winnerSeatId, tableId).toArray()[0]
      : undefined;
    if (winner) {
      const prize = game.mode === "ai" ? Math.floor((game.stake * ONECARD.aiPayoutPercent[game.bots]!) / 100) : game.pot;
      this.move(winner.user_id, prize, "onecard-prize", tableId);
    }
    this.remove(tableId);
  }

  /** 승부 없이 닫는다. 남은 사람이 맡긴 칩을 돌려받고, 먼저 나간 사람의 칩은 똑같이 나눈다 */
  aborted(tableId: string): void {
    const game = this.game(tableId);
    if (!game) return;
    const seats = this.sql.exec<SeatRow>("SELECT * FROM onecard_seats WHERE table_id = ?", tableId).toArray();
    for (const seat of seats) this.move(seat.user_id, Math.floor(game.pot / seats.length), "onecard-refund", tableId);
    this.remove(tableId);
  }

  private remove(tableId: string): void {
    this.sql.exec("DELETE FROM onecard_seats WHERE table_id = ?", tableId);
    this.sql.exec("DELETE FROM onecard_games WHERE table_id = ?", tableId);
  }

  updated(tableId: string, host: string, started: boolean, players: number): void {
    this.sql.exec("UPDATE onecard_games SET host = ?, started = ?, players = ? WHERE table_id = ?", host, started ? 1 : 0, players, tableId);
  }

  rooms(limit: number): OneCardRoomSummary[] {
    return this.sql
      .exec<OneCardGameRow>("SELECT * FROM onecard_games WHERE mode = 'room' ORDER BY started, created_at DESC LIMIT ?", limit)
      .toArray()
      .map((r) => ({
        tableId: r.table_id,
        title: r.title,
        host: r.host,
        stake: r.stake,
        locked: r.pass_hash !== null,
        started: r.started === 1,
        players: r.players,
      }));
  }
}
