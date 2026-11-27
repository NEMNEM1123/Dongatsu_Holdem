/**
 * 핸드 한 판의 상태 머신. 모든 함수는 입력을 바꾸지 않고 새 상태를 돌려준다.
 * 덱은 밖에서 섞어서 넣는다.
 */
import type { Card } from "./cards.ts";
import { evaluate } from "./evaluator.ts";

export type Street = "preflop" | "flop" | "turn" | "river" | "complete";

export interface PlayerInit {
  seat: number;
  id: string;
  stack: number;
}

export interface HandPlayer {
  seat: number;
  id: string;
  startStack: number;
  stack: number;
  /** 이번 베팅 라운드에 낸 칩 */
  bet: number;
  /** 이번 핸드에 낸 칩 전체 */
  committed: number;
  hole: Card[];
  folded: boolean;
  allIn: boolean;
  /** 이번 라운드에서 마지막으로 행동했을 때의 currentBet. 아직 안 했으면 null */
  actedAt: number | null;
}

export interface Reveal {
  seat: number;
  cards: Card[];
  name: string;
  score: number;
  best: Card[];
}

export interface Pot {
  amount: number;
  eligible: number[];
}

export interface PotResult extends Pot {
  winners: { seat: number; amount: number }[];
}

export interface HandResult {
  pots: PotResult[];
  /** 폴드로 끝나면 빈 배열 */
  reveals: Reveal[];
  refund: { seat: number; amount: number } | null;
}

export interface HandState {
  handNo: number;
  sb: number;
  bb: number;
  button: number;
  sbSeat: number;
  bbSeat: number;
  /** 자리 번호 순 */
  players: HandPlayer[];
  deck: Card[];
  board: Card[];
  street: Street;
  toAct: number | null;
  currentBet: number;
  /** 마지막 정식 레이즈의 증가분 */
  minRaise: number;
  lastAggressor: number | null;
  /** 행동할 때마다 증가. 중복·지연 요청을 거르는 데 쓴다 */
  actionSeq: number;
  result: HandResult | null;
}

export type Action =
  | { type: "fold" }
  | { type: "check" }
  | { type: "call" }
  /** amount는 이번 라운드의 총 베팅액("레이즈 400" = 400까지) */
  | { type: "bet"; amount: number }
  | { type: "raise"; amount: number }
  | { type: "allin" };

export type ActionKind = "fold" | "check" | "call" | "bet" | "raise";

export type HandEvent =
  | { type: "blind"; seat: number; kind: "sb" | "bb"; amount: number }
  | { type: "action"; seat: number; action: ActionKind; amount: number; to: number; allIn: boolean }
  | { type: "street"; street: Street; cards: Card[] }
  | { type: "refund"; seat: number; amount: number }
  | { type: "showdown"; reveals: Reveal[] }
  | { type: "pot"; index: number; amount: number; winners: { seat: number; amount: number }[] };

export interface Step {
  state: HandState;
  events: HandEvent[];
}

export interface LegalActions {
  seat: number;
  canCheck: boolean;
  /** 콜에 필요한 칩 (스택보다 클 수 없음) */
  callAmount: number;
  canRaise: boolean;
  minRaiseTo: number;
  maxRaiseTo: number;
}

export class EngineError extends Error {}

const clone = (s: HandState): HandState => structuredClone(s);

export function playerAt(state: HandState, seat: number): HandPlayer {
  const p = state.players.find((x) => x.seat === seat);
  if (!p) throw new EngineError(`핸드에 없는 자리: ${seat}`);
  return p;
}

/** seat 다음 자리부터 시계 방향으로 한 바퀴 */
function orderAfter(state: HandState, seat: number): HandPlayer[] {
  return [...state.players.filter((p) => p.seat > seat), ...state.players.filter((p) => p.seat <= seat)];
}

const alive = (s: HandState) => s.players.filter((p) => !p.folded);
const canStillBet = (s: HandState) => s.players.filter((p) => !p.folded && !p.allIn);

/**
 * 콜해야 하는 목표 금액. 상대가 모두 올인이면 상대가 실제로 낸 금액까지만 맞추면 된다.
 * (예: 빅 블라인드가 모자란 칩으로 올인한 경우)
 */
function callTarget(s: HandState, p: HandPlayer): number {
  const others = alive(s).filter((o) => o !== p);
  if (others.some((o) => !o.allIn)) return s.currentBet;
  return Math.min(s.currentBet, Math.max(0, ...others.map((o) => o.bet)));
}

function needsAction(s: HandState, p: HandPlayer): boolean {
  if (p.folded || p.allIn) return false;
  if (canStillBet(s).length === 1) return p.bet < callTarget(s, p);
  return p.actedAt === null || p.bet < s.currentBet;
}

function put(p: HandPlayer, amount: number): number {
  const n = Math.min(amount, p.stack);
  p.stack -= n;
  p.bet += n;
  p.committed += n;
  if (p.stack === 0) p.allIn = true;
  return n;
}

export function startHand(opts: {
  handNo: number;
  players: readonly PlayerInit[];
  button: number;
  sb: number;
  bb: number;
  /** 섞인 52장 */
  deck: readonly Card[];
}): Step {
  const inits = opts.players.slice().sort((a, b) => a.seat - b.seat);
  if (inits.length < 2) throw new EngineError("2명 이상이어야 합니다");
  if (new Set(inits.map((p) => p.seat)).size !== inits.length) throw new EngineError("자리가 겹칩니다");
  if (inits.some((p) => !Number.isInteger(p.stack) || p.stack <= 0)) throw new EngineError("칩이 없는 참가자");
  if (!inits.some((p) => p.seat === opts.button)) throw new EngineError("버튼 자리가 비어 있습니다");
  if (new Set(opts.deck).size !== 52) throw new EngineError("덱은 서로 다른 52장이어야 합니다");

  const deck = opts.deck.slice();
  const state: HandState = {
    handNo: opts.handNo,
    sb: opts.sb,
    bb: opts.bb,
    button: opts.button,
    sbSeat: 0,
    bbSeat: 0,
    players: inits.map((p) => ({
      seat: p.seat,
      id: p.id,
      startStack: p.stack,
      stack: p.stack,
      bet: 0,
      committed: 0,
      hole: [],
      folded: false,
      allIn: false,
      actedAt: null,
    })),
    deck,
    board: [],
    street: "preflop",
    toAct: null,
    currentBet: opts.bb,
    minRaise: opts.bb,
    lastAggressor: null,
    actionSeq: 0,
    result: null,
  };

  // 헤즈업은 버튼이 스몰 블라인드
  const headsUp = state.players.length === 2;
  state.sbSeat = headsUp ? opts.button : orderAfter(state, opts.button)[0]!.seat;
  state.bbSeat = orderAfter(state, state.sbSeat)[0]!.seat;

  for (let round = 0; round < 2; round++) {
    for (const p of orderAfter(state, opts.button)) p.hole.push(deck.shift()!);
  }

  const events: HandEvent[] = [];
  events.push({ type: "blind", seat: state.sbSeat, kind: "sb", amount: put(playerAt(state, state.sbSeat), opts.sb) });
  events.push({ type: "blind", seat: state.bbSeat, kind: "bb", amount: put(playerAt(state, state.bbSeat), opts.bb) });

  progress(state, state.bbSeat, events);
  return { state, events };
}

export function legalActions(state: HandState): LegalActions | null {
  if (state.toAct === null) return null;
  const p = playerAt(state, state.toAct);
  const callAmount = Math.max(0, Math.min(callTarget(state, p) - p.bet, p.stack));
  const maxRaiseTo = p.bet + p.stack;
  const reopened = p.actedAt === null || state.currentBet - p.actedAt >= state.minRaise;
  const canRaise = reopened && maxRaiseTo > state.currentBet && canStillBet(state).length > 1;
  const fullMin = state.currentBet === 0 ? state.bb : state.currentBet + state.minRaise;
  return {
    seat: p.seat,
    canCheck: callAmount === 0,
    callAmount,
    canRaise,
    minRaiseTo: canRaise ? Math.min(fullMin, maxRaiseTo) : 0,
    maxRaiseTo: canRaise ? maxRaiseTo : 0,
  };
}

export function applyAction(input: HandState, seat: number, action: Action): Step {
  if (input.toAct !== seat) throw new EngineError("차례가 아닙니다");
  const state = clone(input);
  const p = playerAt(state, seat);
  const legal = legalActions(state)!;
  const events: HandEvent[] = [];
  const record = (kind: ActionKind, amount: number) =>
    events.push({ type: "action", seat, action: kind, amount, to: p.bet, allIn: p.allIn });

  const raiseTo = (to: number) => {
    if (!legal.canRaise) throw new EngineError("지금은 레이즈할 수 없습니다");
    if (!Number.isInteger(to)) throw new EngineError("금액은 정수여야 합니다");
    if (to < legal.minRaiseTo || to > legal.maxRaiseTo) {
      throw new EngineError(`레이즈 금액은 ${legal.minRaiseTo}~${legal.maxRaiseTo}`);
    }
    const kind: ActionKind = state.currentBet === 0 ? "bet" : "raise";
    const increase = to - state.currentBet;
    // 최소 레이즈에 못 미치는 올인은 minRaise를 바꾸지 않는다 → 베팅이 다시 열리지 않음
    if (increase >= state.minRaise) state.minRaise = increase;
    const paid = put(p, to - p.bet);
    state.currentBet = to;
    state.lastAggressor = seat;
    p.actedAt = state.currentBet;
    record(kind, paid);
  };

  const call = () => {
    if (legal.callAmount === 0) throw new EngineError("콜할 금액이 없습니다");
    const paid = put(p, legal.callAmount);
    p.actedAt = state.currentBet;
    record("call", paid);
  };

  switch (action.type) {
    case "fold":
      p.folded = true;
      record("fold", 0);
      break;
    case "check":
      if (!legal.canCheck) throw new EngineError("체크할 수 없습니다");
      p.actedAt = state.currentBet;
      record("check", 0);
      break;
    case "call":
      call();
      break;
    case "bet":
      if (state.currentBet !== 0) throw new EngineError("이미 베팅이 있습니다. 레이즈를 사용하세요");
      raiseTo(action.amount);
      break;
    case "raise":
      if (state.currentBet === 0) throw new EngineError("아직 베팅이 없습니다. 벳을 사용하세요");
      raiseTo(action.amount);
      break;
    case "allin":
      if (legal.canRaise) raiseTo(legal.maxRaiseTo);
      else if (legal.callAmount === p.stack) call();
      else throw new EngineError("지금은 올인할 수 없습니다");
      break;
    default:
      throw new EngineError("알 수 없는 행동");
  }

  state.actionSeq++;
  progress(state, seat, events);
  return { state, events };
}

/** 테이블을 떠나는 경우처럼 차례와 상관없이 폴드시킨다. */
export function forceFold(input: HandState, seat: number): Step {
  const state = clone(input);
  const events: HandEvent[] = [];
  const p = state.players.find((x) => x.seat === seat);
  if (!p || p.folded || state.street === "complete") return { state, events };
  p.folded = true;
  state.actionSeq++;
  events.push({ type: "action", seat, action: "fold", amount: 0, to: p.bet, allIn: p.allIn });

  const turn = state.toAct;
  if (alive(state).length > 1 && turn !== null && turn !== seat && needsAction(state, playerAt(state, turn))) {
    return { state, events };
  }
  // 차례였던 사람부터 다시 찾는다 (그 사람 자신도 후보)
  const from = turn === null || turn === seat ? seat : turn - 1;
  progress(state, from, events);
  return { state, events };
}

/** fromSeat 다음부터 행동할 사람을 찾고, 없으면 다음 스트리트 또는 정산 */
function progress(state: HandState, fromSeat: number, events: HandEvent[]): void {
  if (alive(state).length === 1) return settle(state, events);

  let from = fromSeat;
  for (;;) {
    const next = orderAfter(state, from).find((p) => needsAction(state, p));
    if (next) {
      state.toAct = next.seat;
      return;
    }
    if (state.street === "river") return settle(state, events);
    dealStreet(state, events);
    from = state.button;
  }
}

function dealStreet(state: HandState, events: HandEvent[]): void {
  const street: Street = state.street === "preflop" ? "flop" : state.street === "flop" ? "turn" : "river";
  const cards = state.deck.splice(0, street === "flop" ? 3 : 1);
  state.board.push(...cards);
  state.street = street;
  state.currentBet = 0;
  state.minRaise = state.bb;
  for (const p of state.players) {
    p.bet = 0;
    p.actedAt = null;
  }
  // 올인으로 더 이상 베팅이 없으면 쇼다운 순서를 위해 마지막 공격자를 남긴다
  if (canStillBet(state).length > 1) state.lastAggressor = null;
  events.push({ type: "street", street, cards });
}

/**
 * 올인 금액을 경계로 팟을 나눈다. 폴드한 사람의 칩은 팟에는 들어가지만 자격은 없다.
 */
export function computePots(
  players: readonly { seat: number; committed: number; folded: boolean; allIn: boolean }[],
): Pot[] {
  const live = players.filter((p) => !p.folded);
  const top = Math.max(0, ...live.map((p) => p.committed));
  const levels = [...new Set([...live.filter((p) => p.allIn).map((p) => p.committed), top])]
    .filter((v) => v > 0)
    .sort((a, b) => a - b);

  const pots: Pot[] = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const p of players) amount += Math.max(0, Math.min(p.committed, level) - prev);
    const eligible = live.filter((p) => p.committed >= level).map((p) => p.seat);
    pots.push({ amount, eligible });
    prev = level;
  }
  // 남은 사람들보다 많이 내고 폴드한 칩은 마지막 팟에 넣는다
  const rest = players.reduce((sum, p) => sum + Math.max(0, p.committed - prev), 0);
  if (rest > 0) {
    const last = pots[pots.length - 1];
    if (last) last.amount += rest;
    // 남은 사람이 아직 한 푼도 안 낸 경우(블라인드를 낸 사람들이 모두 이탈)
    else pots.push({ amount: rest, eligible: live.map((p) => p.seat) });
  }
  return pots;
}

function settle(state: HandState, events: HandEvent[]): void {
  // 아무도 콜하지 않은 초과분은 돌려준다
  let refund: HandResult["refund"] = null;
  const byCommitted = state.players.slice().sort((a, b) => b.committed - a.committed);
  const excess = byCommitted[0]!.committed - byCommitted[1]!.committed;
  if (excess > 0) {
    const p = byCommitted[0]!;
    p.committed -= excess;
    p.bet = Math.max(0, p.bet - excess);
    p.stack += excess;
    if (p.stack > 0) p.allIn = false;
    refund = { seat: p.seat, amount: excess };
    events.push({ type: "refund", ...refund });
  }

  const contenders = alive(state);
  const reveals: Reveal[] = [];
  if (contenders.length > 1) {
    const first = contenders.find((p) => p.seat === state.lastAggressor);
    const order = orderAfter(state, first ? first.seat - 1 : state.button).filter((p) => !p.folded);
    for (const p of order) {
      const e = evaluate([...p.hole, ...state.board]);
      reveals.push({ seat: p.seat, cards: p.hole.slice(), name: e.name, score: e.score, best: e.best });
    }
    events.push({ type: "showdown", reveals });
  }

  const leftOfButton = orderAfter(state, state.button).map((p) => p.seat);
  const pots: PotResult[] = computePots(state.players).map((pot, index) => {
    let winnerSeats = pot.eligible;
    if (reveals.length && pot.eligible.length > 1) {
      const inPot = reveals.filter((r) => pot.eligible.includes(r.seat));
      const best = Math.max(...inPot.map((r) => r.score));
      winnerSeats = inPot.filter((r) => r.score === best).map((r) => r.seat);
    }
    const ordered = leftOfButton.filter((s) => winnerSeats.includes(s));
    const share = Math.floor(pot.amount / ordered.length);
    const remainder = pot.amount - share * ordered.length;
    const winners = ordered.map((seat, i) => ({ seat, amount: share + (i < remainder ? 1 : 0) }));
    for (const w of winners) playerAt(state, w.seat).stack += w.amount;
    events.push({ type: "pot", index, amount: pot.amount, winners });
    return { ...pot, winners };
  });

  for (const p of state.players) p.bet = 0;
  state.street = "complete";
  state.toAct = null;
  state.result = { pots, reveals, refund };
}
