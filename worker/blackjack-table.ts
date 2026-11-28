/** 블랙잭 테이블 하나의 Durable Object. 공통 부분은 game-table.ts, 규칙은 blackjack-room.ts */
import { secureRandomInt } from "../shared/cards.ts";
import { BlackjackRoom, createBlackjackRoomState, type BlackjackOutbox, type BlackjackRoomState } from "./blackjack-room.ts";
import { GameTable } from "./game-table.ts";
import type { Lobby } from "./lobby.ts";

export interface BlackjackEntry {
  userId: number;
  seatId: string;
  name: string;
  chips: number;
}

export type CreateBlackjackTable = Parameters<typeof createBlackjackRoomState>[0] & { entry: BlackjackEntry };

const deps = { now: () => Date.now(), randomInt: secureRandomInt };

export class BlackjackTable extends GameTable<BlackjackRoomState> {
  protected restore(state: BlackjackRoomState): BlackjackRoom {
    return new BlackjackRoom(state, deps);
  }

  async create({ entry, ...options }: CreateBlackjackTable): Promise<boolean> {
    if (this.room) return false;
    const room = this.restore(createBlackjackRoomState(options));
    if (!room.join(entry)) return false;
    this.room = room;
    await this.commit();
    return true;
  }

  async join(entry: BlackjackEntry): Promise<boolean> {
    if (!(this.room as BlackjackRoom | null)?.join(entry)) return false;
    await this.commit();
    return true;
  }

  protected async deliver(lobby: DurableObjectStub<Lobby>, tableId: string, message: BlackjackOutbox): Promise<void> {
    if (message.type === "cashout") await lobby.blackjackCashOut(message.seatId, message.chips);
    else if (message.type === "play") await lobby.reportPlay(`blackjack:${tableId}:${message.roundNo}`, "blackjack", message.ms, message.turns);
    else if (message.type === "stacks") await lobby.blackjackStacks(message.stacks);
    else if (message.type === "room") await lobby.blackjackTableUpdated(tableId, message.host, message.players);
    else await lobby.blackjackTableClosed(tableId);
  }
}
