/**
 * AI 플레이어. 판단 함수는 BotView(자기 카드 + 공개 정보)만 받는다.
 * 상대 카드와 남은 덱은 이 파일의 어떤 입력에도 들어오지 않는다.
 */
import { fullDeck, rankOf, suitOf, type Card, type RandomInt } from "./cards.ts";
import { legalActions, type Action, type HandEvent, type HandState, type LegalActions, type Street } from "./engine.ts";
import { Category, categoryOf, scoreHand } from "./evaluator.ts";
import type { Difficulty } from "./protocol.ts";
import { BOT } from "./rules.ts";

/** 공개된 행동만으로 쌓는 상대 성향 */
export interface OpponentStats {
  hands: number;
  /** 블라인드 외에 스스로 칩을 넣은 핸드 수 */
  vpip: number;
  /** 프리플랍에 레이즈한 핸드 수 */
  pfr: number;
  raises: number;
  calls: number;
  folds: number;
}

export type BotMemory = Record<string, OpponentStats>;

export interface BotView {
  hole: Card[];
  board: Card[];
  street: Street;
  legal: LegalActions;
  bb: number;
  /** 이번 핸드에 모인 칩 전체 */
  pot: number;
  myBet: number;
  myStack: number;
  /** 0(가장 먼저 행동) ~ 1(버튼) */
  position: number;
  /** 아직 폴드하지 않은 상대. stats는 어려움 난이도에서만 사용 */
  opponents: { stats: OpponentStats | null; isAggressor: boolean }[];
  /** 이번 라운드의 벳·레이즈 횟수 */
  raisesThisStreet: number;
}

export function botViewFor(
  hand: HandState,
  seat: number,
  history: readonly HandEvent[] = [],
  memory: BotMemory = {},
): BotView {
  const me = hand.players.find((p) => p.seat === seat)!;
  const order = [...hand.players.filter((p) => p.seat > hand.button), ...hand.players.filter((p) => p.seat <= hand.button)];
  const streetStart = history.map((e) => e.type).lastIndexOf("street");
  return {
    hole: me.hole.slice(),
    board: hand.board.slice(),
    street: hand.street,
    legal: legalActions(hand)!,
    bb: hand.bb,
    pot: hand.players.reduce((sum, p) => sum + p.committed, 0),
    myBet: me.bet,
    myStack: me.stack,
    position: order.findIndex((p) => p.seat === seat) / Math.max(1, order.length - 1),
    opponents: hand.players
      .filter((p) => p.seat !== seat && !p.folded)
      .map((p) => ({
        stats: memory[p.id] ? { ...memory[p.id]! } : null,
        isAggressor: hand.lastAggressor === p.seat,
      })),
    raisesThisStreet: history
      .slice(streetStart + 1)
      .filter((e) => e.type === "action" && (e.action === "raise" || e.action === "bet")).length,
  };
}

/** 핸드가 끝난 뒤 공개된 행동 기록으로 성향을 갱신한다 */
export function observeHand(
  memory: BotMemory,
  players: readonly { seat: number; id: string }[],
  history: readonly HandEvent[],
): void {
  const idOf = new Map(players.map((p) => [p.seat, p.id]));
  const voluntary = new Set<string>();
  const preflopRaisers = new Set<string>();
  for (const { id } of players) {
    memory[id] ??= { hands: 0, vpip: 0, pfr: 0, raises: 0, calls: 0, folds: 0 };
    memory[id].hands++;
  }
  let preflop = true;
  for (const event of history) {
    if (event.type === "street") preflop = false;
    if (event.type !== "action") continue;
    const id = idOf.get(event.seat);
    if (!id) continue;
    const stats = memory[id]!;
    if (event.action === "fold") stats.folds++;
    if (event.action === "call") stats.calls++;
    if (event.action === "raise" || event.action === "bet") stats.raises++;
    if (preflop && (event.action === "call" || event.action === "raise")) voluntary.add(id);
    if (preflop && event.action === "raise") preflopRaisers.add(id);
  }
  for (const id of voluntary) memory[id]!.vpip++;
  for (const id of preflopRaisers) memory[id]!.pfr++;
}

// ───────── 손패 평가 ─────────

/** 두 장짜리 시작 패의 세기 (Chen 공식, 대략 -1 ~ 20) */
export function chenScore(a: Card, b: Card): number {
  const hi = Math.max(rankOf(a), rankOf(b));
  const lo = Math.min(rankOf(a), rankOf(b));
  let score = hi === 14 ? 10 : hi === 13 ? 8 : hi === 12 ? 7 : hi === 11 ? 6 : hi / 2;
  if (hi === lo) return Math.max(5, score * 2);
  if (suitOf(a) === suitOf(b)) score += 2;
  const gap = hi - lo - 1;
  score -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
  if (gap <= 1 && hi < 12) score += 1;
  return score;
}

/**
 * 몬테카를로 승률(동점은 나눠 계산). 상대 패는 모르는 카드에서 무작위로 뽑는다.
 * minStrength: 상대별로 이보다 약한 시작 패는 대체로 갖고 있지 않다고 본다.
 */
export function estimateEquity(
  hole: readonly Card[],
  board: readonly Card[],
  minStrength: readonly number[],
  iterations: number,
  rand: RandomInt,
): number {
  const known = new Set([...hole, ...board]);
  const unknown = fullDeck().filter((c) => !known.has(c));
  let total = 0;
  for (let i = 0; i < iterations; i++) {
    let top = 0;
    /** unknown의 앞쪽 top장은 이번 시행에 이미 사용 */
    const draw = (): Card => {
      const j = top + rand(unknown.length - top);
      const card = unknown[j]!;
      unknown[j] = unknown[top]!;
      unknown[top++] = card;
      return card;
    };
    const hands = minStrength.map((min) => {
      let pair: [Card, Card] = [draw(), draw()];
      for (let retry = 0; retry < 3 && chenScore(pair[0], pair[1]) < min; retry++) {
        top -= 2;
        pair = [draw(), draw()];
      }
      return pair;
    });
    const full = board.slice();
    while (full.length < 5) full.push(draw());
    const mine = scoreHand([...hole, ...full]);
    let ties = 1;
    let lost = false;
    for (const other of hands) {
      const score = scoreHand([...other, ...full]);
      if (score > mine) {
        lost = true;
        break;
      }
      if (score === mine) ties++;
    }
    if (!lost) total += 1 / ties;
  }
  return total / iterations;
}

// ───────── 행동 만들기 ─────────

const chance = (rand: RandomInt, p: number) => rand(10_000) < p * 10_000;

const passive = (v: BotView): Action => (v.legal.canCheck ? { type: "check" } : { type: "call" });
const giveUp = (v: BotView): Action => (v.legal.canCheck ? { type: "check" } : { type: "fold" });

/** 콜한 뒤의 팟에 fraction을 곱한 크기로 벳·레이즈. 불가능하면 콜/체크 */
function aggress(v: BotView, fraction: number): Action {
  const { legal } = v;
  if (!legal.canRaise) return passive(v);
  const currentBet = v.myBet + legal.callAmount;
  let to = Math.round((currentBet + fraction * (v.pot + legal.callAmount)) / v.bb) * v.bb;
  to = Math.min(legal.maxRaiseTo, Math.max(legal.minRaiseTo, to));
  // 남는 칩이 거의 없으면 올인
  if (legal.maxRaiseTo - to < to * 0.2) to = legal.maxRaiseTo;
  return { type: currentBet === 0 ? "bet" : "raise", amount: to };
}

// ───────── 난이도별 판단 ─────────

/** 쉬움: 손패 세기만 본다. 실수가 많고 블러프는 거의 없다. */
function easy(v: BotView, rand: RandomInt): Action {
  let strength: number;
  if (v.board.length === 0) {
    strength = Math.max(0, Math.min(1, (chenScore(v.hole[0]!, v.hole[1]!) + 1) / 17));
  } else {
    const category = categoryOf(scoreHand([...v.hole, ...v.board]));
    const pocketPair = rankOf(v.hole[0]!) === rankOf(v.hole[1]!);
    const hitsBoard = v.hole.some((h) => v.board.some((b) => rankOf(b) === rankOf(h)));
    if (category >= Category.Trips) strength = 0.9;
    else if (category === Category.TwoPair) strength = hitsBoard || pocketPair ? 0.7 : 0.3;
    else if (category === Category.Pair) strength = hitsBoard || pocketPair ? 0.5 : 0.2;
    else strength = v.hole.some((h) => rankOf(h) === 14) ? 0.22 : 0.12;
  }
  const callCost = v.legal.callAmount / Math.max(1, v.myStack);

  if (strength > 0.75 && chance(rand, 0.4)) return aggress(v, 0.5);
  if (v.legal.canCheck) return chance(rand, 0.03) ? aggress(v, 0.5) : { type: "check" };
  // 실수: 약한 패로 따라가거나, 괜찮은 패를 버린다
  if (chance(rand, 0.18)) return callCost < 0.2 ? passive(v) : giveUp(v);
  const needed = 0.18 + callCost * 0.8;
  return strength >= needed ? passive(v) : giveUp(v);
}


/** 보통·어려움: 승률 추정과 팟 오즈를 비교하고 위치를 고려한다 */
function thinking(v: BotView, difficulty: "normal" | "hard", rand: RandomInt): Action {
  const hard = difficulty === "hard";
  const { legal } = v;
  const opponents = Math.max(1, v.opponents.length);
  const read = hard ? readOpponents(v) : null;

  // 어려움: 참여를 적게 하는 상대는 강한 시작 패를 가졌다고 보고 계산
  const minStrength = Array.from({ length: opponents }, (_, i) => {
    const stats = v.opponents[i]?.stats;
    if (!hard || !stats || stats.hands < 8) return -2;
    const vpip = stats.vpip / stats.hands;
    return vpip < 0.2 ? 7 : vpip < 0.35 ? 5 : vpip < 0.5 ? 3 : -2;
  });
  const iterations = hard ? BOT.simulationsHard : BOT.simulationsNormal;
  const equity = estimateEquity(v.hole, v.board, minStrength, iterations, rand);

  // 크게 베팅한 상대는 무작위 패보다 강하다
  const pressure = Math.min(1, legal.callAmount / Math.max(v.bb * 3, v.pot - legal.callAmount));
  let discount = 0.22 * pressure + 0.06 * Math.max(0, v.raisesThisStreet - 1);
  if (read && read.aggressorTendency !== null) discount *= read.aggressorTendency;
  const adjusted = equity * (1 - Math.min(0.45, discount));

  /** 1이면 평균, 클수록 상대 수에 비해 강함 */
  const edge = adjusted * (opponents + 1);
  const late = v.position > 0.65 ? 1 : 0;
  const strong = 1.35 + 0.08 * (opponents - 1) - 0.06 * late;
  let bluffRate = (0.05 + 0.05 * late) / opponents;
  if (read) bluffRate *= read.bluffFactor;

  const valueSize = (): number => {
    if (!hard) return adjusted > 0.75 ? 0.75 : 0.55;
    const sizes = adjusted > 0.8 ? [0.65, 0.85, 1, 1.25] : adjusted > 0.6 ? [0.5, 0.65, 0.8] : [0.33, 0.45, 0.6];
    return sizes[rand(sizes.length)]! * (read?.valueFactor ?? 1);
  };
  const bluffSize = (): number => (hard ? [0.4, 0.65, 0.9][rand(3)]! : 0.5);
  const preflop = v.board.length === 0;

  if (legal.canCheck) {
    if (edge > strong && chance(rand, hard ? 0.82 : 0.8)) return aggress(v, valueSize());
    if (chance(rand, bluffRate)) return aggress(v, bluffSize());
    return { type: "check" };
  }

  const potOdds = legal.callAmount / (v.pot + legal.callAmount);
  const stackShare = legal.callAmount / Math.max(1, v.myStack);

  if (edge > strong + 0.25 && v.raisesThisStreet < 3 && chance(rand, 0.7)) {
    // 이미 여러 번 올랐으면 정말 강할 때만 더 올린다
    if (v.raisesThisStreet < 2 || adjusted > 0.7) return aggress(v, valueSize());
  }
  // 스택의 큰 부분을 걸 때는 여유가 있어야 한다
  if (stackShare > 0.4) {
    return adjusted > Math.max(potOdds + 0.12, 0.9 / (opponents + 1) + 0.08) ? passive(v) : giveUp(v);
  }
  if (preflop && legal.callAmount <= v.bb) {
    const playable = chenScore(v.hole[0]!, v.hole[1]!) >= (late ? 4 : 6);
    if (playable || adjusted >= potOdds + 0.05) return passive(v);
    return giveUp(v);
  }
  if (adjusted + 0.03 * late >= potOdds + 0.02) return passive(v);
  if (v.raisesThisStreet <= 1 && chance(rand, bluffRate * 0.4)) return aggress(v, bluffSize());
  return giveUp(v);
}

interface Read {
  /** 1보다 크면 공격자의 베팅을 더 믿고, 작으면 덜 믿는다 */
  aggressorTendency: number | null;
  bluffFactor: number;
  valueFactor: number;
}

function readOpponents(v: BotView): Read {
  const known = v.opponents.filter((o) => o.stats && o.stats.hands >= 8);
  const aggressor = known.find((o) => o.isAggressor)?.stats;
  let aggressorTendency: number | null = null;
  if (aggressor) {
    const ratio = aggressor.raises / Math.max(1, aggressor.raises + aggressor.calls);
    aggressorTendency = ratio < 0.25 ? 1.45 : ratio > 0.55 ? 0.55 : 1;
  }
  if (!known.length) return { aggressorTendency, bluffFactor: 1, valueFactor: 1 };
  const average = (pick: (s: OpponentStats) => number) => known.reduce((sum, o) => sum + pick(o.stats!), 0) / known.length;
  const foldRate = average((s) => s.folds / Math.max(1, s.folds + s.calls + s.raises));
  // 자주 접는 상대에게는 블러프를 늘리고, 잘 따라오는 상대에게는 가치 베팅을 키운다
  const bluffFactor = foldRate > 0.5 ? 1.8 : foldRate < 0.25 ? 0.3 : 1;
  return { aggressorTendency, bluffFactor, valueFactor: foldRate < 0.25 ? 1.2 : 1 };
}

export function decide(view: BotView, difficulty: Difficulty, rand: RandomInt): Action {
  return difficulty === "easy" ? easy(view, rand) : thinking(view, difficulty, rand);
}
