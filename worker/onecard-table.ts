/** 원카드 방 하나의 Durable Object. 공통 부분은 game-table.ts, 규칙은 onecard-room.ts */
import { secureRandomInt } from "../shared/cards.ts";
import { GameTable } from "./game-table.ts";
import type { Lobby } from "./lobby.ts";
import { OneCardRoom, createOneCardState, type OneCardOutbox, type OneCardRoomState } from "./onecard-room.ts";

export interface OneCardEntry {
  userId: number;
  seatId: string;
  name: string;
}

export type CreateOneCard = Parameters<typeof createOneCardState>[0] & { entry: OneCardEntry };

const deps = { now: () => Date.now(), randomInt: secureRandomInt };

export class OneCardTable extends GameTable<OneCardRoomState> {
  protected restore(state: OneCardRoomState): OneCardRoom {
    return new OneCardRoom(state, deps);
  }

  async create({ entry, ...options }: CreateOneCard): Promise<boolean> {
    if (this.room) return false;
    const room = this.restore(createOneCardState(options));
    if (!room.join(entry)) return false;
    this.room = room;
    await this.commit();
    return true;
  }

  async join(entry: OneCardEntry): Promise<boolean> {
    if (!(this.room as OneCardRoom | null)?.join(entry)) return false;
    await this.commit();
    return true;
  }

  protected async deliver(lobby: DurableObjectStub<Lobby>, tableId: string, message: OneCardOutbox): Promise<void> {
    if (message.type === "leave") await lobby.oneCardLeft(message.seatId, message.refund);
    else if (message.type === "finish") await lobby.oneCardFinished(tableId, message.winnerSeatId);
    else if (message.type === "abort") await lobby.oneCardAborted(tableId);
    else if (message.type === "play") await lobby.reportPlay(`onecard:${tableId}`, "onecard", message.ms, message.turns);
    else await lobby.oneCardUpdated(tableId, message.host, message.started, message.players);
  }
}
