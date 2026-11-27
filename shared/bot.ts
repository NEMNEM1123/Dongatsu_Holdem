import type { Card, RandomInt } from "./cards.ts";
import type { Action, HandState, LegalActions } from "./engine.ts";
import { legalActions } from "./engine.ts";
import type { Difficulty } from "./protocol.ts";

/** 봇이 볼 수 있는 정보 전부. 상대 카드와 남은 덱은 담지 않는다. */
export interface BotView {
  hole: Card[];
  board: Card[];
  legal: LegalActions;
}

export function botViewFor(hand: HandState, seat: number): BotView {
  const me = hand.players.find((p) => p.seat === seat)!;
  return { hole: me.hole.slice(), board: hand.board.slice(), legal: legalActions(hand)! };
}

export function decide(view: BotView, _difficulty: Difficulty, _rand: RandomInt): Action {
  return view.legal.canCheck ? { type: "check" } : { type: "call" };
}
