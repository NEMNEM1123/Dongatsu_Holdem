import { type Card, rankOf, suitOf } from "./cards.ts";

export const Category = {
  HighCard: 0,
  Pair: 1,
  TwoPair: 2,
  Trips: 3,
  Straight: 4,
  Flush: 5,
  FullHouse: 6,
  Quads: 7,
  StraightFlush: 8,
} as const;

const NAMES = ["하이카드", "원페어", "투페어", "트리플", "스트레이트", "플러시", "풀하우스", "포카드", "스트레이트 플러시"];

const BASE = 15;
const CATEGORY_UNIT = BASE ** 5;

/** 랭크 비트마스크에서 가장 높은 스트레이트의 탑 랭크. 없으면 0. A-2-3-4-5는 5. */
function straightHigh(mask: number): number {
  const m = mask & (1 << 14) ? mask | (1 << 1) : mask;
  for (let high = 14; high >= 5; high--) {
    const need = 0b11111 << (high - 4);
    if ((m & need) === need) return high;
  }
  return 0;
}

function pack(category: number, ranks: readonly number[]): number {
  let v = category;
  for (let i = 0; i < 5; i++) v = v * BASE + (ranks[i] ?? 0);
  return v;
}

/**
 * 5~7장 중 가장 좋은 5장의 점수. 클수록 강하고, 같으면 동점.
 * 봇의 몬테카를로에서도 쓰므로 조합을 돌지 않고 직접 계산한다.
 */
export function scoreHand(cards: readonly Card[]): number {
  const count = new Array<number>(15).fill(0);
  const suitMask = [0, 0, 0, 0];
  const suitCount = [0, 0, 0, 0];
  let mask = 0;
  for (const c of cards) {
    const r = rankOf(c);
    const s = suitOf(c);
    count[r]!++;
    mask |= 1 << r;
    suitMask[s]! |= 1 << r;
    suitCount[s]!++;
  }
  const flushSuit = suitCount.findIndex((n) => n >= 5);
  if (flushSuit >= 0) {
    const high = straightHigh(suitMask[flushSuit]!);
    if (high) return pack(Category.StraightFlush, [high]);
  }

  const quads: number[] = [];
  const trips: number[] = [];
  const pairs: number[] = [];
  const singles: number[] = [];
  for (let r = 14; r >= 2; r--) {
    const n = count[r]!;
    if (n === 4) quads.push(r);
    else if (n === 3) trips.push(r);
    else if (n === 2) pairs.push(r);
    else if (n === 1) singles.push(r);
  }
  /** exclude에 없는 랭크 중 높은 것부터 n개 */
  const kickers = (n: number, ...exclude: number[]): number[] => {
    const out: number[] = [];
    for (let r = 14; r >= 2 && out.length < n; r--) {
      if (count[r]! > 0 && !exclude.includes(r)) out.push(r);
    }
    return out;
  };

  if (quads.length) return pack(Category.Quads, [quads[0]!, ...kickers(1, quads[0]!)]);
  if (trips.length && (trips.length > 1 || pairs.length)) {
    return pack(Category.FullHouse, [trips[0]!, Math.max(trips[1] ?? 0, pairs[0] ?? 0)]);
  }
  if (flushSuit >= 0) {
    const ranks: number[] = [];
    for (let r = 14; r >= 2 && ranks.length < 5; r--) {
      if (suitMask[flushSuit]! & (1 << r)) ranks.push(r);
    }
    return pack(Category.Flush, ranks);
  }
  const high = straightHigh(mask);
  if (high) return pack(Category.Straight, [high]);
  if (trips.length) return pack(Category.Trips, [trips[0]!, ...kickers(2, trips[0]!)]);
  if (pairs.length >= 2) {
    const [a, b] = [pairs[0]!, pairs[1]!];
    return pack(Category.TwoPair, [a, b, ...kickers(1, a, b)]);
  }
  if (pairs.length) return pack(Category.Pair, [pairs[0]!, ...kickers(3, pairs[0]!)]);
  return pack(Category.HighCard, singles.slice(0, 5));
}

export const categoryOf = (score: number): number => Math.floor(score / CATEGORY_UNIT);

export function handName(score: number): string {
  const cat = categoryOf(score);
  const top = Math.floor(score / BASE ** 4) % BASE;
  if (cat === Category.StraightFlush && top === 14) return "로열 스트레이트 플러시";
  return NAMES[cat]!;
}

export interface Evaluation {
  score: number;
  category: number;
  name: string;
  /** 승패를 만든 5장 */
  best: Card[];
}

export function evaluate(cards: readonly Card[]): Evaluation {
  if (cards.length < 5 || cards.length > 7) throw new Error("카드는 5~7장이어야 합니다");
  const score = scoreHand(cards);
  return { score, category: categoryOf(score), name: handName(score), best: bestFive(cards, score) };
}

function bestFive(cards: readonly Card[], score: number): Card[] {
  const combo: Card[] = [];
  const search = (from: number): boolean => {
    if (combo.length === 5) return scoreHand(combo) === score;
    for (let i = from; i < cards.length; i++) {
      combo.push(cards[i]!);
      if (search(i + 1)) return true;
      combo.pop();
    }
    return false;
  };
  if (!search(0)) throw new Error("best five not found");
  return combo;
}
