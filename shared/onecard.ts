/**
 * 원카드 규칙과 AI. 순수 함수만 둔다. 상태를 바꾸는 함수는 새 상태를 돌려준다.
 * AI에게는 자기 손패와 모두에게 보이는 정보만 넘긴다.
 */
import { fullDeck, rankOf, shuffle, suitOf, type Card, type RandomInt } from "./cards.ts";
import { ONECARD } from "./rules.ts";

/** 0..51은 일반 카드, 그 뒤 두 장은 조커 */
export const BLACK_JOKER: Card = 52;
export const COLOR_JOKER: Card = 53;
export const isJoker = (c: Card): boolean => c >= BLACK_JOKER;

export const oneCardDeck = (): Card[] => [...fullDeck(), BLACK_JOKER, COLOR_JOKER];

/** 공격 카드가 쌓는 장수. 공격 카드가 아니면 0 */
export function attackOf(c: Card): number {
  if (c === COLOR_JOKER) return ONECARD.attack.colorJoker;
  if (c === BLACK_JOKER) return ONECARD.attack.blackJoker;
  if (rankOf(c) === 2) return ONECARD.attack.two;
  if (rankOf(c) === 14) return suitOf(c) === 0 ? ONECARD.attack.spadeAce : ONECARD.attack.ace;
  return 0;
}

export const RANK_SUIT_CHANGE = 7;
export const RANK_SKIP = 11;
export const RANK_REVERSE = 12;
export const RANK_AGAIN = 13;

const isSpecial = (c: Card): boolean =>
  isJoker(c) || attackOf(c) > 0 || [RANK_SUIT_CHANGE, RANK_SKIP, RANK_REVERSE, RANK_AGAIN].includes(rankOf(c));

export interface OneCardPlayer {
  hand: Card[];
  /** 파산했거나 나간 사람 */
  out: boolean;
}

/** 모두에게 보이는 값 */
export interface TableTop {
  top: Card;
  /** 지금 맞춰야 하는 문양. 조커 뒤에는 null(아무거나) */
  suit: number | null;
  /** 쌓인 공격 장수. 0이면 공격 중이 아님 */
  attack: number;
}

export interface OneCardState extends TableTop {
  players: OneCardPlayer[];
  deck: Card[];
  /** 버린 카드. 맨 뒤가 top */
  pile: Card[];
  turn: number;
  dir: 1 | -1;
  /** 행동할 때마다 늘어난다. 같은 요청이 두 번 처리되지 않게 한다 */
  turnNo: number;
  winner: number | null;
}

export type OneCardEvent =
  | { type: "play"; player: number; card: Card; suit: number | null }
  | { type: "draw"; player: number; count: number }
  | { type: "bankrupt"; player: number }
  | { type: "win"; player: number };

export interface OneCardStep {
  state: OneCardState;
  events: OneCardEvent[];
}

export function startOneCard(playerCount: number, randomInt: RandomInt, first = randomInt(playerCount)): OneCardState {
  const deck = shuffle(oneCardDeck(), randomInt);
  const players = Array.from({ length: playerCount }, () => ({ hand: deck.splice(0, ONECARD.handSize), out: false }));
  // 첫 카드는 효과가 없는 카드로 시작한다
  const top = deck.splice(deck.findIndex((c) => !isSpecial(c)), 1)[0]!;
  return { players, deck, pile: [top], top, suit: suitOf(top), attack: 0, turn: first, dir: 1, turnNo: 0, winner: null };
}

export function canPlay(table: TableTop, card: Card): boolean {
  const { top, suit, attack } = table;
  if (attack > 0) {
    // 공격을 받으면 더 약하지 않은 공격 카드로만 넘길 수 있다
    if (attackOf(card) < attackOf(top)) return false;
    if (isJoker(card)) return true;
    if (isJoker(top)) return false;
    return rankOf(card) === rankOf(top) || suitOf(card) === suit;
  }
  if (isJoker(card) || suit === null) return true;
  return suitOf(card) === suit || (!isJoker(top) && rankOf(card) === rankOf(top));
}

const clone = (s: OneCardState): OneCardState => ({
  ...s,
  players: s.players.map((p) => ({ hand: p.hand.slice(), out: p.out })),
  deck: s.deck.slice(),
  pile: s.pile.slice(),
});

/** from에서 차례 방향으로 steps번 넘어간 사람 (나간 사람은 건너뛴다) */
function seatAfter(s: OneCardState, from: number, steps = 1): number {
  let at = from;
  for (let moved = 0; moved < steps; ) {
    at = (at + s.dir + s.players.length) % s.players.length;
    if (!s.players[at]!.out) moved++;
  }
  return at;
}

const alive = (s: OneCardState): number[] => s.players.flatMap((p, i) => (p.out ? [] : [i]));

/** 한 명만 남으면 그 사람이 이긴다 */
function checkLastStanding(s: OneCardState, events: OneCardEvent[]): void {
  const left = alive(s);
  if (s.winner === null && left.length === 1) {
    s.winner = left[0]!;
    events.push({ type: "win", player: s.winner });
  }
}

/** 탈락한 사람의 카드는 덱 아래로 돌아간다 */
function eliminate(s: OneCardState, player: number): void {
  const target = s.players[player]!;
  s.deck.push(...target.hand);
  target.hand = [];
  target.out = true;
}

/** 덱이 모자라면 맨 위를 뺀 버린 카드를 섞어 다시 쓴다. 그래도 없으면 있는 만큼만 */
function takeCards(s: OneCardState, count: number, randomInt: RandomInt): Card[] {
  const taken: Card[] = [];
  while (taken.length < count) {
    if (!s.deck.length) {
      if (s.pile.length <= 1) break;
      s.deck = shuffle(s.pile.splice(0, s.pile.length - 1), randomInt);
    }
    taken.push(s.deck.shift()!);
  }
  return taken;
}

/** 카드를 받게 하고, 너무 많아지면 파산시킨다 */
function give(s: OneCardState, player: number, count: number, randomInt: RandomInt, events: OneCardEvent[]): void {
  const cards = takeCards(s, count, randomInt);
  s.players[player]!.hand.push(...cards);
  events.push({ type: "draw", player, count: cards.length });
  if (s.players[player]!.hand.length >= ONECARD.bankruptAt) {
    eliminate(s, player);
    events.push({ type: "bankrupt", player });
  }
}

/** 낼 수 없는 카드면 null. 7은 suit(바꿀 문양)이 필요하다 */
export function playCard(state: OneCardState, player: number, card: Card, suit?: number): OneCardStep | null {
  if (state.winner !== null || state.turn !== player) return null;
  const index = state.players[player]!.hand.indexOf(card);
  if (index < 0 || !canPlay(state, card)) return null;
  const changes = !isJoker(card) && rankOf(card) === RANK_SUIT_CHANGE;
  if (changes && !(Number.isInteger(suit) && suit! >= 0 && suit! <= 3)) return null;

  const s = clone(state);
  const hand = s.players[player]!.hand;
  hand.splice(index, 1);
  s.pile.push(card);
  s.top = card;
  s.suit = isJoker(card) ? null : changes ? suit! : suitOf(card);
  s.attack += attackOf(card);
  s.turnNo++;
  const events: OneCardEvent[] = [{ type: "play", player, card, suit: changes ? suit! : null }];
  if (!hand.length) {
    s.winner = player;
    events.push({ type: "win", player });
    return { state: s, events };
  }
  const rank = isJoker(card) ? 0 : rankOf(card);
  if (rank === RANK_AGAIN) return { state: s, events };
  let steps = rank === RANK_SKIP ? 2 : 1;
  if (rank === RANK_REVERSE) {
    s.dir = s.dir === 1 ? -1 : 1;
    // 둘이서는 방향을 바꿔도 상대 차례라, 한 번 더 하는 것으로 친다
    if (alive(s).length === 2) steps = 2;
  }
  s.turn = seatAfter(s, player, steps);
  return { state: s, events };
}

/** 낼 카드가 없거나 내지 않을 때. 공격을 받는 중이면 쌓인 만큼 먹는다 */
export function drawCards(state: OneCardState, player: number, randomInt: RandomInt): OneCardStep | null {
  if (state.winner !== null || state.turn !== player) return null;
  const s = clone(state);
  const events: OneCardEvent[] = [];
  const count = s.attack || 1;
  s.attack = 0;
  s.turnNo++;
  give(s, player, count, randomInt, events);
  checkLastStanding(s, events);
  if (s.winner === null) s.turn = seatAfter(s, player);
  return { state: s, events };
}

/** "원카드"를 먼저 외치지 못해 받는 벌칙. 차례는 바뀌지 않는다 */
export function penalize(state: OneCardState, player: number, randomInt: RandomInt): OneCardStep {
  const s = clone(state);
  const events: OneCardEvent[] = [];
  if (s.winner === null && !s.players[player]!.out) {
    give(s, player, ONECARD.callPenalty, randomInt, events);
    checkLastStanding(s, events);
  }
  return { state: s, events };
}

/** 나가거나 자리를 비운 사람을 뺀다 */
export function forfeit(state: OneCardState, player: number): OneCardStep {
  const s = clone(state);
  const events: OneCardEvent[] = [];
  if (s.winner !== null || s.players[player]!.out) return { state: s, events };
  eliminate(s, player);
  s.turnNo++;
  checkLastStanding(s, events);
  if (s.winner === null && s.turn === player) s.turn = seatAfter(s, player);
  return { state: s, events };
}

// ───────── AI ─────────

export interface BotInput extends TableTop {
  hand: Card[];
  /** 다음 차례 사람의 손패 수 */
  nextCount: number;
}

export type BotChoice = { type: "draw" } | { type: "play"; card: Card; suit?: number };

export function chooseBotMove(input: BotInput): BotChoice {
  const options = input.hand.filter((c) => canPlay(input, c));
  if (!options.length) return { type: "draw" };
  const held = [0, 1, 2, 3].map((suit) => input.hand.filter((c) => !isJoker(c) && suitOf(c) === suit).length);
  const danger = input.nextCount <= 3;
  const score = (card: Card): number => {
    const attack = attackOf(card);
    // 조커와 공격 카드는 다음 사람이 이기기 직전이 아니면 아껴 둔다
    if (isJoker(card)) return danger ? 100 + attack : -20 + attack;
    if (attack) return danger ? 80 + attack : -5;
    const rank = rankOf(card);
    if (rank === RANK_AGAIN) return 40;
    if (rank === RANK_SKIP || rank === RANK_REVERSE) return danger ? 50 : 15;
    if (rank === RANK_SUIT_CHANGE) return 5;
    return 10 + held[suitOf(card)]!;
  };
  const card = options.reduce((best, c) => (score(c) > score(best) ? c : best));
  if (isJoker(card) || rankOf(card) !== RANK_SUIT_CHANGE) return { type: "play", card };
  const rest = [0, 1, 2, 3].map((suit) => input.hand.filter((c) => c !== card && !isJoker(c) && suitOf(c) === suit).length);
  return { type: "play", card, suit: rest.indexOf(Math.max(...rest)) };
}
