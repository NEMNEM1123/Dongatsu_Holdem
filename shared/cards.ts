/** 카드는 0..51 정수: (랭크-2)*4 + 문양. 랭크 2..14(A=14). */
export type Card = number;

/** 문양 순서: 스페이드, 하트, 다이아, 클럽 */
export const SUIT_CHARS = "shdc";
const RANK_CHARS = "23456789TJQKA";

export const rankOf = (c: Card): number => (c >> 2) + 2;
export const suitOf = (c: Card): number => c & 3;
export const makeCard = (rank: number, suit: number): Card => (rank - 2) * 4 + suit;

export function cardToString(c: Card): string {
  return RANK_CHARS.charAt(rankOf(c) - 2) + SUIT_CHARS.charAt(suitOf(c));
}

export function parseCard(s: string): Card {
  const r = RANK_CHARS.indexOf(s.charAt(0));
  const u = SUIT_CHARS.indexOf(s.charAt(1));
  if (s.length !== 2 || r < 0 || u < 0) throw new Error(`잘못된 카드: ${s}`);
  return makeCard(r + 2, u);
}

/** "As Kd 2c" → [Card, Card, Card] */
export const parseCards = (s: string): Card[] => s.trim().split(/\s+/).map(parseCard);

export const fullDeck = (): Card[] => Array.from({ length: 52 }, (_, i) => i);

/** 0 이상 n 미만의 정수를 돌려주는 난수 함수 */
export type RandomInt = (n: number) => number;

/** crypto 기반, 나머지 편향 없는 정수 난수 */
export const secureRandomInt: RandomInt = (n) => {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while (buf[0]! >= limit);
  return buf[0]! % n;
};

/** Fisher–Yates. 원본은 바꾸지 않는다. */
export function shuffle<T>(items: readonly T[], randomInt: RandomInt = secureRandomInt): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}
