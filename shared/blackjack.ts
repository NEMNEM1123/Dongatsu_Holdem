/**
 * 블랙잭 한 판(딜러와 1:1). 순수 함수만 둔다.
 * 덱은 서버에만 있고, 판마다 새로 섞은 한 벌을 쓴다.
 */
import { rankOf, type Card } from "./cards.ts";
import { BLACKJACK } from "./rules.ts";

export type BlackjackMove = "hit" | "stand" | "double";
export const BLACKJACK_MOVES: readonly BlackjackMove[] = ["hit", "stand", "double"];

export type BlackjackOutcome = "blackjack" | "win" | "push" | "lose";

export interface BlackjackState {
  /** 지금까지 건 칩 (더블이면 두 배) */
  bet: number;
  player: Card[];
  dealer: Card[];
  /** 남은 덱. 앞에서부터 뽑는다 */
  deck: Card[];
  /** null이면 진행 중 */
  outcome: BlackjackOutcome | null;
}

/** A는 11로 세고, 넘치면 1로 바꾼다. soft는 아직 11로 세는 A가 있다는 뜻 */
export function handValue(cards: readonly Card[]): { total: number; soft: boolean } {
  let total = 0;
  let highAces = 0;
  for (const card of cards) {
    const rank = rankOf(card);
    if (rank === 14) {
      total += 11;
      highAces++;
    } else total += Math.min(rank, 10);
  }
  while (total > 21 && highAces > 0) {
    total -= 10;
    highAces--;
  }
  return { total, soft: highAces > 0 };
}

export const isNatural = (cards: readonly Card[]): boolean => cards.length === 2 && handValue(cards).total === 21;

export const isBet = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= BLACKJACK.minBet && (v as number) <= BLACKJACK.maxBet && (v as number) % BLACKJACK.betStep === 0;

/** 끝난 손패끼리의 승패. 블랙잭은 세 장 이상의 21보다 세고, 내가 넘치면 딜러와 상관없이 진다 */
export function compareHands(player: readonly Card[], dealer: readonly Card[]): BlackjackOutcome {
  const mine = handValue(player).total;
  const theirs = handValue(dealer).total;
  if (mine > 21) return "lose";
  const natural = isNatural(player);
  if (natural !== isNatural(dealer)) return natural ? "blackjack" : "lose";
  if (natural) return "push";
  return theirs > 21 || mine > theirs ? "win" : mine === theirs ? "push" : "lose";
}

/** 건 칩 가운데 돌려받는 칩 (건 칩 포함) */
export function payoutOf(bet: number, outcome: BlackjackOutcome | null): number {
  switch (outcome) {
    case "blackjack":
      return bet + (bet * 3) / 2;
    case "win":
      return bet * 2;
    case "push":
      return bet;
    default:
      return 0;
  }
}

/** 테이블의 AI. 자기 손패와 딜러의 앞면만 본다 */
export function chooseDealerGameMove(hand: readonly Card[], dealerUp: Card, mayDouble: boolean): BlackjackMove {
  const { total, soft } = handValue(hand);
  const up = handValue([dealerUp]).total;
  if (soft) return total <= 17 ? "hit" : "stand";
  if (mayDouble && (total === 10 || total === 11) && up <= 9) return "double";
  if (total <= 11) return "hit";
  if (total >= 17) return "stand";
  return up <= 6 ? "stand" : "hit";
}

/** 딜러의 블랙잭은 받자마자 확인한다. 그래서 더블한 칩을 딜러 블랙잭에 잃는 일은 없다 */
export function dealBlackjack(bet: number, deck: readonly Card[]): BlackjackState {
  const [a, b, c, d, ...rest] = deck as [Card, Card, Card, Card, ...Card[]];
  const state: BlackjackState = { bet, player: [a, c], dealer: [b, d], deck: rest, outcome: null };
  if (isNatural(state.player) || isNatural(state.dealer)) state.outcome = compareHands(state.player, state.dealer);
  return state;
}

export const canDouble = (state: BlackjackState): boolean => state.outcome === null && state.player.length === 2;

/** 딜러가 규칙대로 뽑고 승패를 정한다 */
function finish(state: BlackjackState): BlackjackState {
  const dealer = state.dealer.slice();
  const deck = state.deck.slice();
  while (handValue(dealer).total < BLACKJACK.dealerStandsOn) dealer.push(deck.shift()!);
  return { ...state, dealer, deck, outcome: compareHands(state.player, dealer) };
}

/** 원본은 바꾸지 않는다. 할 수 없는 행동이면 null */
export function playBlackjack(state: BlackjackState, move: BlackjackMove): BlackjackState | null {
  if (state.outcome !== null) return null;
  if (move === "stand") return finish(state);
  if (move === "double" && !canDouble(state)) return null;

  const [card, ...deck] = state.deck as [Card, ...Card[]];
  const next: BlackjackState = { ...state, bet: move === "double" ? state.bet * 2 : state.bet, player: [...state.player, card], deck };
  const { total } = handValue(next.player);
  // 넘치면 딜러는 더 뽑지 않는다
  if (total > 21) return { ...next, outcome: "lose" };
  return move === "double" || total === 21 ? finish(next) : next;
}

/** 판이 끝났을 때 잔고로 돌려주는 칩 (건 칩 포함) */
export const blackjackPayout = (state: BlackjackState): number => payoutOf(state.bet, state.outcome);
