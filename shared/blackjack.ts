/**
 * 블랙잭 한 판(딜러와 1:1). 순수 함수만 둔다.
 * 덱은 서버에만 있고, 판마다 새로 섞은 한 벌을 쓴다.
 */
import { rankOf, type Card } from "./cards.ts";
import { BLACKJACK } from "./rules.ts";

/** 차례인 핸드에 하는 행동 */
export type BlackjackPlayMove = "hit" | "stand" | "double" | "split" | "surrender";
/** insure·decline은 딜러 앞면이 A일 때 인슈어런스를 들지 정하는 행동 */
export type BlackjackMove = BlackjackPlayMove | "insure" | "decline";
export const BLACKJACK_MOVES: readonly BlackjackMove[] = ["hit", "stand", "double", "split", "surrender", "insure", "decline"];

export type BlackjackOutcome = "blackjack" | "win" | "push" | "lose" | "surrender";

export interface BlackjackHand {
  cards: Card[];
  /** 이 핸드에 건 칩 (더블이면 두 배) */
  bet: number;
  /** 더 할 행동이 없음 */
  done: boolean;
  /** 스플릿으로 생긴 핸드. 여기서 나온 두 장짜리 21은 블랙잭이 아니다 */
  split: boolean;
  /** 판이 끝나기 전에는 null. 서렌더만 바로 정해진다 */
  outcome: BlackjackOutcome | null;
}

export interface BlackjackState {
  phase: "insurance" | "playing" | "over";
  /** 스플릿하기 전에는 하나 */
  hands: BlackjackHand[];
  /** 인슈어런스에 건 칩. 들지 않았으면 0 */
  insurance: number;
  dealer: Card[];
  /** 남은 덱. 앞에서부터 뽑는다 */
  deck: Card[];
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

export const newHand = (cards: Card[], bet: number): BlackjackHand => ({
  cards,
  bet,
  done: isNatural(cards),
  split: false,
  outcome: null,
});

export const isBlackjackHand = (hand: BlackjackHand): boolean => !hand.split && isNatural(hand.cards);

/** 아직 행동할 첫 핸드. 없으면 -1 */
export const activeHand = (hands: readonly BlackjackHand[]): number => hands.findIndex((h) => !h.done);

/** 핸드에 건 칩의 합 (인슈어런스 제외) */
export const handBets = (hands: readonly BlackjackHand[]): number => hands.reduce((sum, h) => sum + h.bet, 0);

export const insuranceCost = (bet: number): number => bet / 2;

/** 인슈어런스는 2:1. 돌려받는 칩 (건 칩 포함) */
export const insuranceReturn = (insurance: number, dealer: readonly Card[]): number => (isNatural(dealer) ? insurance * 3 : 0);

/** 딜러 앞면(첫 장)이 A면 블랙잭을 확인하기 전에 인슈어런스를 묻는다 */
export const offersInsurance = (dealerUp: Card): boolean => rankOf(dealerUp) === 14;

export const insuranceMoves = (bet: number, funds: number): BlackjackMove[] =>
  funds >= insuranceCost(bet) ? ["insure", "decline"] : ["decline"];

/**
 * 차례인 핸드에서 할 수 있는 행동. funds는 더 걸 수 있는 칩.
 * 스플릿은 같은 숫자 두 장, 서렌더는 나누지 않은 처음 두 장에서만 한다.
 */
export function handMoves(hands: readonly BlackjackHand[], index: number, funds: number): BlackjackPlayMove[] {
  const hand = hands[index];
  if (!hand || hand.done) return [];
  const moves: BlackjackPlayMove[] = ["hit", "stand"];
  if (hand.cards.length !== 2) return moves;
  if (funds >= hand.bet) {
    moves.push("double");
    const pair = rankOf(hand.cards[0]!) === rankOf(hand.cards[1]!);
    if (pair && hands.length < BLACKJACK.maxHands) moves.push("split");
  }
  if (hands.length === 1 && !hand.split) moves.push("surrender");
  return moves;
}

/** 할 수 있는 행동인지는 handMoves로 먼저 확인한다. 원본은 바꾸지 않는다 */
export function applyHandMove(
  hands: readonly BlackjackHand[],
  index: number,
  move: BlackjackPlayMove,
  draw: () => Card,
): BlackjackHand[] {
  const hand = hands[index]!;
  const next = hands.slice();
  if (move === "stand") next[index] = { ...hand, done: true };
  else if (move === "surrender") next[index] = { ...hand, done: true, outcome: "surrender" };
  else if (move === "split") {
    const aces = rankOf(hand.cards[0]!) === 14;
    const halves = hand.cards.map((first): BlackjackHand => {
      const cards = [first, draw()];
      // A를 나누면 한 장씩만 받는다
      return { cards, bet: hand.bet, done: aces || handValue(cards).total === 21, split: true, outcome: null };
    });
    next.splice(index, 1, ...halves);
  } else {
    const cards = [...hand.cards, draw()];
    const bet = move === "double" ? hand.bet * 2 : hand.bet;
    next[index] = { ...hand, cards, bet, done: move === "double" || handValue(cards).total >= 21 };
  }
  return next;
}

/** 딜러가 더 뽑아 겨뤄야 하는 핸드가 있는지. 모두 넘쳤거나 블랙잭이거나 서렌더면 없다 */
export const needsDealer = (hands: readonly BlackjackHand[]): boolean =>
  hands.some((h) => h.outcome === null && handValue(h.cards).total <= 21 && !isBlackjackHand(h));

/** 끝난 손패끼리의 승패. 블랙잭은 세 장 이상의 21보다 세고, 내가 넘치면 딜러와 상관없이 진다 */
export function compareHands(player: readonly Card[], dealer: readonly Card[], natural = isNatural(player)): BlackjackOutcome {
  const mine = handValue(player).total;
  const theirs = handValue(dealer).total;
  if (mine > 21) return "lose";
  if (natural !== isNatural(dealer)) return natural ? "blackjack" : "lose";
  if (natural) return "push";
  return theirs > 21 || mine > theirs ? "win" : mine === theirs ? "push" : "lose";
}

export const settleHand = (hand: BlackjackHand, dealer: readonly Card[]): BlackjackHand => ({
  ...hand,
  done: true,
  outcome: hand.outcome ?? compareHands(hand.cards, dealer, isBlackjackHand(hand)),
});

/** 건 칩 가운데 돌려받는 칩 (건 칩 포함) */
export function payoutOf(bet: number, outcome: BlackjackOutcome | null): number {
  switch (outcome) {
    case "blackjack":
      return bet + (bet * 3) / 2;
    case "win":
      return bet * 2;
    case "push":
      return bet;
    case "surrender":
      return bet / 2;
    default:
      return 0;
  }
}

/** 테이블의 AI. 자기 손패와 딜러의 앞면만 본다. moves에 있는 행동만 고른다 */
export function chooseDealerGameMove(hand: readonly Card[], dealerUp: Card, moves: readonly BlackjackPlayMove[]): BlackjackPlayMove {
  const { total, soft } = handValue(hand);
  const up = handValue([dealerUp]).total;
  if (moves.includes("split")) {
    const rank = rankOf(hand[0]!);
    const split =
      rank === 14 ||
      rank === 8 ||
      ((rank === 2 || rank === 3 || rank === 7) && up <= 7) ||
      (rank === 6 && up <= 6) ||
      (rank === 9 && up <= 9 && up !== 7);
    if (split) return "split";
  }
  if (soft) return total <= 17 ? "hit" : "stand";
  if (moves.includes("surrender") && ((total === 16 && up >= 9) || (total === 15 && up === 10))) return "surrender";
  if (moves.includes("double") && (total === 10 || total === 11) && up <= 9) return "double";
  if (total <= 11) return "hit";
  if (total >= 17) return "stand";
  return up <= 6 ? "stand" : "hit";
}

/** 딜러가 규칙대로 뽑고 승패를 정한다 */
function finish(state: BlackjackState): BlackjackState {
  const dealer = state.dealer.slice();
  const deck = state.deck.slice();
  if (!isNatural(dealer) && needsDealer(state.hands)) {
    while (handValue(dealer).total < BLACKJACK.dealerStandsOn) dealer.push(deck.shift()!);
  }
  return { ...state, phase: "over", dealer, deck, hands: state.hands.map((h) => settleHand(h, dealer)) };
}

/** 딜러의 블랙잭은 행동하기 전에 확인한다. 그래서 더블·스플릿한 칩을 딜러 블랙잭에 잃는 일은 없다 */
function peek(state: BlackjackState): BlackjackState {
  if (isNatural(state.dealer) || activeHand(state.hands) < 0) return finish(state);
  return { ...state, phase: "playing" };
}

export function dealBlackjack(bet: number, deck: readonly Card[]): BlackjackState {
  const [a, b, c, d, ...rest] = deck as [Card, Card, Card, Card, ...Card[]];
  const state: BlackjackState = { phase: "insurance", hands: [newHand([a, c], bet)], insurance: 0, dealer: [b, d], deck: rest };
  return offersInsurance(b) ? state : peek(state);
}

/** funds는 더 걸 수 있는 칩(잔고) */
export function blackjackMoves(state: BlackjackState, funds = Number.POSITIVE_INFINITY): BlackjackMove[] {
  if (state.phase === "over") return [];
  if (state.phase === "insurance") return insuranceMoves(state.hands[0]!.bet, funds);
  return handMoves(state.hands, activeHand(state.hands), funds);
}

/** 원본은 바꾸지 않는다. 할 수 없는 행동이면 null */
export function playBlackjack(state: BlackjackState, move: BlackjackMove): BlackjackState | null {
  if (!blackjackMoves(state).includes(move)) return null;
  if (move === "insure") return peek({ ...state, insurance: insuranceCost(state.hands[0]!.bet) });
  if (move === "decline") return peek(state);

  const deck = state.deck.slice();
  const hands = applyHandMove(state.hands, activeHand(state.hands), move, () => deck.shift()!);
  const next = { ...state, hands, deck };
  return activeHand(hands) < 0 ? finish(next) : next;
}

/** 지금까지 건 칩 (인슈어런스 포함) */
export const blackjackStake = (state: BlackjackState): number => handBets(state.hands) + state.insurance;

/** 판이 끝났을 때 잔고로 돌려주는 칩 (건 칩 포함) */
export const blackjackPayout = (state: BlackjackState): number =>
  state.phase !== "over"
    ? 0
    : state.hands.reduce((sum, h) => sum + payoutOf(h.bet, h.outcome), insuranceReturn(state.insurance, state.dealer));

/** 스플릿이 없던 때 저장한 혼자 하기 판도 이어서 할 수 있게 지금 형태로 바꾼다 */
export function upgradeBlackjack<T extends BlackjackState>(saved: T): T {
  if (saved.hands) return saved;
  const { bet, player, outcome, ...rest } = saved as unknown as { bet: number; player: Card[]; outcome: BlackjackOutcome | null };
  // 그때는 받자마자 딜러의 블랙잭을 확인했으므로 인슈어런스는 묻지 않는다
  const hand: BlackjackHand = { cards: player, bet, done: outcome !== null, split: false, outcome };
  return { ...rest, phase: outcome === null ? "playing" : "over", hands: [hand], insurance: 0 } as unknown as T;
}
