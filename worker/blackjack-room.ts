/**
 * 블랙잭 테이블 운영(베팅, 차례, 딜러, 이탈, AI). 같은 딜러를 상대하고 칩은 각자 정산한다.
 * Cloudflare에 의존하지 않는다. 저장·전송·알람은 game-table.ts가 담당한다.
 */
import {
  activeHand, applyHandMove, BLACKJACK_MOVES, chooseDealerGameMove, handBets, handMoves, handValue, insuranceCost, insuranceMoves,
  insuranceReturn, isBet, isNatural, needsDealer, newHand, offersInsurance, payoutOf, settleHand,
  type BlackjackHand, type BlackjackMove, type BlackjackOutcome, type BlackjackPlayMove,
} from "../shared/blackjack.ts";
import { fullDeck, shuffle, type Card, type RandomInt } from "../shared/cards.ts";
import type { BlackjackTableView, CloseReason, GameTableMode } from "../shared/protocol.ts";
import { BLACKJACK, BLACKJACK_TABLE, BOT, TIMING } from "../shared/rules.ts";
import type { GameRoom, GameOutput } from "./game-table.ts";

export interface BlackjackSeat {
  /** AI는 null */
  userId: number | null;
  /** Lobby의 참가 기록 (칩 반환용). AI는 null */
  seatId: string | null;
  name: string;
  /** 테이블 위 칩. AI는 쓰지 않는다 */
  stack: number;
  connected: boolean;
  disconnectedAt: number | null;
  /** 베팅 시간을 연달아 놓친 수 */
  missed: number;
  /** 이번 판이 끝나면 내보낸다. 그때까지는 자동으로 스탠드 */
  leaving: CloseReason | null;
  /** 처음에 건 칩. 0이면 이번 판에 참여하지 않는다 */
  bet: number;
  /** 나눠 주기 전에는 비어 있고, 스플릿하면 늘어난다 */
  hands: BlackjackHand[];
  /** 인슈어런스에 건 칩. null이면 아직 정하지 않음 */
  insurance: number | null;
  payout: number;
}

export type BlackjackOutbox =
  /** 테이블에서 잔고로 */
  | { type: "cashout"; seatId: string; chips: number }
  /** 판이 끝난 뒤의 테이블 위 칩. 비정상 종료 때 돌려줄 값 */
  | { type: "stacks"; stacks: { seatId: string; chips: number }[] }
  | { type: "room"; host: string; players: number }
  /** 서버 플레이 통계. 판마다 한 번 */
  | { type: "play"; roundNo: number; ms: number; turns: number }
  | { type: "closed" };

export interface BlackjackRoomState {
  id: string;
  mode: GameTableMode;
  title: string;
  botCount: number;
  seats: BlackjackSeat[];
  phase: "betting" | "insurance" | "playing" | "result";
  dealer: Card[];
  deck: Card[];
  turn: number | null;
  roundNo: number;
  /** 카드를 받거나 멈출 때마다 늘어난다. 같은 요청이 두 번 처리되지 않게 한다 */
  version: number;
  /** 베팅 마감(첫 베팅 뒤에 생김) 또는 차례 마감 */
  deadline: number | null;
  botAt: number | null;
  nextRoundAt: number | null;
  /** 아무도 걸지 않으면 테이블을 닫는 시각 */
  idleAt: number | null;
  closed: boolean;
  outbox: BlackjackOutbox[];
  announced: string;
  /** 플레이 통계: 이번 판에 처음 건 시각, 사람의 턴 수 */
  roundStartedAt: number | null;
  roundTurns: number;
}

export interface BlackjackDeps {
  now: () => number;
  randomInt: RandomInt;
}

export function createBlackjackRoomState(options: {
  id: string;
  mode: GameTableMode;
  title: string;
  botCount: number;
}): BlackjackRoomState {
  return {
    ...options,
    seats: [],
    phase: "betting",
    dealer: [],
    deck: [],
    turn: null,
    roundNo: 1,
    version: 0,
    deadline: null,
    botAt: null,
    nextRoundAt: null,
    idleAt: null,
    closed: false,
    outbox: [],
    announced: "",
    roundStartedAt: null,
    roundTurns: 0,
  };
}

const newSeat = (fields: Pick<BlackjackSeat, "userId" | "seatId" | "name" | "stack" | "connected" | "disconnectedAt">): BlackjackSeat => ({
  ...fields,
  missed: 0,
  leaving: null,
  bet: 0,
  hands: [],
  insurance: 0,
  payout: 0,
});

/** 이번 판에 테이블 칩에서 나간 합 (더블·스플릿·인슈어런스 포함) */
const stakeOf = (seat: BlackjackSeat): number => (seat.hands.length ? handBets(seat.hands) : seat.bet) + (seat.insurance ?? 0);

/** 스플릿이 없던 때 저장한 방 상태를 지금 형태로 바꾼다 */
function upgradeSeats(state: BlackjackRoomState): void {
  type OldSeat = { hand?: Card[]; done?: boolean; outcome?: BlackjackOutcome | null };
  for (const seat of state.seats as (BlackjackSeat & OldSeat)[]) {
    if (seat.hands) continue;
    const cards = seat.hand ?? [];
    // 예전에는 더블하면 seat.bet이 두 배가 됐다. 한 핸드이므로 그대로 그 핸드의 베팅이다
    seat.hands = cards.length ? [{ cards, bet: seat.bet, done: seat.done ?? false, split: false, outcome: seat.outcome ?? null }] : [];
    seat.insurance = 0;
    delete seat.hand;
    delete seat.done;
    delete seat.outcome;
  }
}

export class BlackjackRoom implements GameRoom<BlackjackRoomState> {
  state: BlackjackRoomState;
  private deps: BlackjackDeps;
  private out: GameOutput = { changed: false, kicked: [] };

  constructor(state: BlackjackRoomState, deps: BlackjackDeps) {
    upgradeSeats(state);
    this.state = state;
    this.deps = deps;
  }

  takeOutput(): GameOutput {
    const out = this.out;
    this.out = { changed: false, kicked: [] };
    return out;
  }

  private get now(): number {
    return this.deps.now();
  }

  private indexOf(userId: number): number {
    return this.state.seats.findIndex((s) => s.userId === userId);
  }

  private humans(): BlackjackSeat[] {
    return this.state.seats.filter((s) => s.userId !== null);
  }

  private between(min: number, max: number): number {
    return min + this.deps.randomInt(max - min + 1);
  }

  // ───────── 참가·접속 ─────────

  /** 판 중간에 들어오면 다음 판부터 한다 */
  join(info: { userId: number; seatId: string; name: string; chips: number }): boolean {
    const { state } = this;
    if (state.closed || this.indexOf(info.userId) >= 0) return false;
    if (this.humans().length >= (state.mode === "ai" ? 1 : BLACKJACK_TABLE.maxPlayers)) return false;
    const first = state.seats.length === 0;
    state.seats.push(
      newSeat({ userId: info.userId, seatId: info.seatId, name: info.name, stack: info.chips, connected: false, disconnectedAt: this.now }),
    );
    if (first) {
      this.addBots();
      this.openBetting();
    }
    this.announce();
    this.out.changed = true;
    return true;
  }

  private addBots(): void {
    const used = new Set(this.state.seats.map((s) => s.name));
    for (let i = 0; i < this.state.botCount; i++) {
      const free = BOT.names.filter((n) => !used.has(n));
      const name = free[this.deps.randomInt(free.length)] ?? `돈까스${i + 1}`;
      used.add(name);
      this.state.seats.push(newSeat({ userId: null, seatId: null, name, stack: 0, connected: true, disconnectedAt: null }));
    }
  }

  canConnect(userId: number): boolean {
    const seat = this.state.seats[this.indexOf(userId)];
    return !this.state.closed && !!seat && !seat.leaving;
  }

  connect(userId: number): void {
    const seat = this.state.seats[this.indexOf(userId)];
    if (!seat) return;
    seat.connected = true;
    seat.disconnectedAt = null;
    this.out.changed = true;
  }

  disconnect(userId: number): void {
    const seat = this.state.seats[this.indexOf(userId)];
    if (!seat?.connected) return;
    seat.connected = false;
    seat.disconnectedAt = this.now;
    this.out.changed = true;
    this.maybeDeal();
  }

  private announce(): void {
    const { state } = this;
    if (state.mode !== "room" || state.closed) return;
    const host = this.humans()[0]?.name ?? "";
    const players = this.humans().length;
    const key = `${host}|${players}`;
    if (key === state.announced) return;
    state.announced = key;
    state.outbox.push({ type: "room", host, players });
  }

  /** 칩을 돌려주고 자리를 비운다. 판이 진행 중이 아닐 때만 부른다 */
  private removeSeat(index: number, reason: CloseReason): void {
    const seat = this.state.seats[index]!;
    // 아직 나누기 전에 건 칩은 돌려준다. 결과가 나온 뒤에는 이미 정산돼 있다
    const chips = seat.stack + (this.state.phase === "betting" ? seat.bet : 0);
    this.state.outbox.push({ type: "cashout", seatId: seat.seatId!, chips });
    this.out.kicked.push({ userId: seat.userId!, reason });
    this.state.seats.splice(index, 1);
    this.out.changed = true;
  }

  private shutIfEmpty(): boolean {
    if (this.humans().length) return false;
    this.state.closed = true;
    this.state.deadline = this.state.botAt = this.state.nextRoundAt = this.state.idleAt = null;
    this.state.outbox.push({ type: "closed" });
    this.out.changed = true;
    return true;
  }

  leave(userId: number, reason: CloseReason = "left"): void {
    const { state } = this;
    const index = this.indexOf(userId);
    const seat = state.seats[index];
    if (state.closed || !seat || seat.leaving) return;
    if ((state.phase === "playing" || state.phase === "insurance") && seat.bet > 0) {
      // 건 칩은 판에 남는다. 인슈어런스는 들지 않고 남은 핸드는 스탠드로 처리하며, 판이 끝나면 정산해 돌려준다
      seat.leaving = reason;
      seat.connected = false;
      seat.disconnectedAt = null;
      this.out.kicked.push({ userId, reason });
      this.out.changed = true;
      if (state.phase === "insurance") this.decideInsurance(index, false);
      else if (state.turn === index) this.forfeit(index);
      return;
    }
    this.removeSeat(index, reason);
    // 앞자리가 빠지면 차례 번호가 밀린다
    if (state.turn !== null && index < state.turn) state.turn--;
    if (this.shutIfEmpty()) return;
    this.announce();
    if (state.phase === "betting") {
      if (!this.humans().some((s) => s.bet > 0)) state.deadline = null;
      this.maybeDeal();
    }
  }

  /** 관리자가 닫거나 점검할 때. 끝나지 않은 판에 건 칩은 돌려준다 */
  close(reason: CloseReason): void {
    const { state } = this;
    if (state.closed) return;
    for (let i = state.seats.length - 1; i >= 0; i--) {
      const seat = state.seats[i]!;
      if (seat.userId === null) continue;
      const chips = seat.stack + (state.phase === "result" ? 0 : stakeOf(seat));
      state.outbox.push({ type: "cashout", seatId: seat.seatId!, chips });
      if (!seat.leaving) this.out.kicked.push({ userId: seat.userId, reason });
      state.seats.splice(i, 1);
    }
    this.shutIfEmpty();
  }

  // ───────── 베팅 ─────────

  private openBetting(): void {
    const { state } = this;
    state.phase = "betting";
    state.dealer = [];
    state.deck = [];
    state.turn = null;
    state.deadline = state.botAt = state.nextRoundAt = null;
    state.roundStartedAt = null;
    state.roundTurns = 0;
    state.idleAt = this.now + BLACKJACK_TABLE.idleMs;
    for (const seat of state.seats) {
      Object.assign(seat, { hands: [], insurance: 0, payout: 0, bet: 0 });
      if (seat.userId === null) {
        seat.bet = BLACKJACK_TABLE.botBets[this.deps.randomInt(BLACKJACK_TABLE.botBets.length)]!;
      }
    }
  }

  bet(userId: number, roundNo: unknown, amount: unknown): string | null {
    const { state } = this;
    const seat = state.seats[this.indexOf(userId)];
    if (state.closed || !seat || state.phase !== "betting" || roundNo !== state.roundNo) return "지금은 걸 수 없습니다";
    if (seat.bet > 0) return "이미 걸었습니다";
    if (!isBet(amount) || amount > seat.stack) return "걸 수 없는 금액입니다";
    seat.stack -= amount;
    seat.bet = amount;
    seat.missed = 0;
    state.deadline ??= this.now + BLACKJACK_TABLE.betMs;
    state.roundStartedAt ??= this.now;
    this.out.changed = true;
    this.maybeDeal();
    return null;
  }

  /** 접속해 있는 사람이 모두 걸었으면 기다리지 않고 나눈다 */
  private maybeDeal(): void {
    const { state } = this;
    if (state.closed || state.phase !== "betting") return;
    const humans = this.humans();
    if (humans.some((s) => s.bet > 0) && humans.every((s) => s.bet > 0 || !s.connected)) this.deal();
  }

  private betTimeout(): void {
    const { state } = this;
    state.deadline = null;
    for (let i = state.seats.length - 1; i >= 0; i--) {
      const seat = state.seats[i]!;
      if (seat.userId === null || seat.bet > 0) continue;
      seat.missed++;
      if (seat.missed >= BLACKJACK_TABLE.missedToKick) this.removeSeat(i, "sitout");
    }
    this.announce();
    if (this.humans().some((s) => s.bet > 0)) this.deal();
  }

  // ───────── 진행 ─────────

  private deal(): void {
    const { state } = this;
    state.deck = shuffle(fullDeck(), this.deps.randomInt);
    state.phase = "playing";
    state.idleAt = null;
    state.dealer = [this.draw(), this.draw()];
    for (const seat of state.seats) {
      if (seat.bet) seat.hands = [newHand([this.draw(), this.draw()], seat.bet)];
    }
    state.version++;
    this.out.changed = true;
    if (!offersInsurance(state.dealer[0]!)) return this.peek();

    state.phase = "insurance";
    state.deadline = this.now + BLACKJACK_TABLE.turnMs;
    // AI는 들지 않는다. 이미 나가기로 한 사람도 마찬가지다
    for (const seat of state.seats) if (seat.bet) seat.insurance = seat.userId === null ? 0 : null;
  }

  /** 여러 명이 여러 번 나누면 한 벌이 모자랄 수 있다. 그때는 새로 섞은 한 벌을 이어 쓴다 */
  private draw(): Card {
    const { state } = this;
    if (!state.deck.length) state.deck = shuffle(fullDeck(), this.deps.randomInt);
    return state.deck.shift()!;
  }

  // ───────── 인슈어런스 ─────────

  /** 차례 없이 각자 정한다. 모두 정하면 딜러의 블랙잭을 확인한다 */
  private decideInsurance(index: number, insure: boolean): void {
    const { state } = this;
    const seat = state.seats[index]!;
    if (seat.insurance !== null) return;
    const cost = insure ? insuranceCost(seat.bet) : 0;
    seat.stack -= cost;
    seat.insurance = cost;
    this.countTurn(index);
    this.out.changed = true;
    this.maybePeek();
  }

  private maybePeek(): void {
    const { state } = this;
    if (state.phase !== "insurance" || state.seats.some((s) => s.insurance === null)) return;
    state.phase = "playing";
    state.deadline = null;
    // 정하는 동안에는 올리지 않는다. 올리면 동시에 보낸 다른 사람의 결정이 거절된다
    state.version++;
    this.peek();
  }

  private insuranceTimeout(): void {
    const waiting = this.state.seats.filter((s) => s.insurance === null);
    for (const seat of waiting) this.decideInsurance(this.state.seats.indexOf(seat), false);
  }

  // ───────── 차례 ─────────

  /** 딜러의 블랙잭은 아무도 행동하기 전에 확인한다 */
  private peek(): void {
    if (isNatural(this.state.dealer)) return this.settle();
    this.advance(-1);
  }

  /** from 다음에서 아직 할 일이 있는 자리로. 없으면 딜러 차례 */
  private advance(from: number): void {
    const { state } = this;
    const next = state.seats.findIndex((s, i) => i > from && activeHand(s.hands) >= 0);
    if (next < 0) return this.dealerPlay();
    state.turn = next;
    if (state.seats[next]!.leaving) return this.forfeit(next);
    this.beginTurn();
  }

  private beginTurn(): void {
    const { state } = this;
    const bot = state.seats[state.turn!]!.userId === null;
    state.deadline = this.now + BLACKJACK_TABLE.turnMs;
    state.botAt = bot ? this.now + this.between(TIMING.botDelayMinMs, TIMING.botDelayMaxMs) : null;
  }

  private countTurn(index: number): void {
    if (this.state.seats[index]!.userId !== null) this.state.roundTurns++;
  }

  /** 나가는 사람의 남은 핸드는 모두 스탠드 */
  private forfeit(index: number): void {
    const seat = this.state.seats[index]!;
    this.countTurn(index);
    seat.hands = seat.hands.map((h) => ({ ...h, done: true }));
    this.state.version++;
    this.out.changed = true;
    this.advance(index);
  }

  /** 차례인 핸드에서 할 수 있는 행동. AI는 칩을 쓰지 않아 제한이 없다 */
  private movesFor(seat: BlackjackSeat): BlackjackPlayMove[] {
    return handMoves(seat.hands, activeHand(seat.hands), seat.userId === null ? Number.POSITIVE_INFINITY : seat.stack);
  }

  private apply(index: number, move: BlackjackPlayMove): void {
    const seat = this.state.seats[index]!;
    this.countTurn(index);
    const before = handBets(seat.hands);
    seat.hands = applyHandMove(seat.hands, activeHand(seat.hands), move, () => this.draw());
    if (seat.userId !== null) seat.stack -= handBets(seat.hands) - before;
    this.state.version++;
    this.out.changed = true;
    // 할 핸드가 남아 있으면 같은 사람의 차례가 이어진다
    if (activeHand(seat.hands) < 0) return this.advance(index);
    this.beginTurn();
  }

  act(userId: number, version: unknown, move: unknown): string | null {
    const { state } = this;
    const index = this.indexOf(userId);
    const seat = state.seats[index];
    if (state.closed || !seat || version !== state.version) return "지금은 할 수 없습니다";
    if (!BLACKJACK_MOVES.includes(move as BlackjackMove)) return "잘못된 행동입니다";
    if (state.phase === "insurance") {
      if (seat.insurance !== null) return "지금은 할 수 없습니다";
      if (!insuranceMoves(seat.bet, seat.stack).includes(move as BlackjackMove)) return "지금은 할 수 없는 행동입니다";
      this.decideInsurance(index, move === "insure");
      return null;
    }
    if (state.phase !== "playing" || state.turn !== index) return "지금은 할 수 없습니다";
    const allowed = this.movesFor(seat).find((m) => m === move);
    if (!allowed) return "지금은 할 수 없는 행동입니다";
    this.apply(index, allowed);
    return null;
  }

  private dealerPlay(): void {
    const { state } = this;
    // 모두 넘쳤거나 블랙잭이거나 서렌더면 딜러는 더 뽑지 않는다
    const contested = state.seats.some((s) => needsDealer(s.hands));
    while (contested && handValue(state.dealer).total < BLACKJACK.dealerStandsOn) state.dealer.push(this.draw());
    this.settle();
  }

  private settle(): void {
    const { state } = this;
    state.phase = "result";
    state.turn = state.deadline = state.botAt = null;
    state.nextRoundAt = this.now + BLACKJACK_TABLE.resultMs;
    for (const seat of state.seats) {
      if (!seat.bet) continue;
      seat.hands = seat.hands.map((h) => settleHand(h, state.dealer));
      seat.payout = seat.hands.reduce((sum, h) => sum + payoutOf(h.bet, h.outcome), insuranceReturn(seat.insurance ?? 0, state.dealer));
      if (seat.userId !== null) seat.stack += seat.payout;
    }
    // 첫 베팅부터 결과를 보는 시간까지를 참여한 사람마다 센다
    const players = this.humans().filter((s) => s.bet > 0).length;
    const length = this.now - (state.roundStartedAt ?? this.now) + BLACKJACK_TABLE.resultMs;
    state.outbox.push({ type: "play", roundNo: state.roundNo, ms: players * length, turns: state.roundTurns });
    state.outbox.push({ type: "stacks", stacks: this.humans().map((s) => ({ seatId: s.seatId!, chips: s.stack })) });
    this.out.changed = true;
  }

  private nextRound(): void {
    const { state } = this;
    for (let i = state.seats.length - 1; i >= 0; i--) {
      const seat = state.seats[i]!;
      if (seat.userId === null) continue;
      if (seat.leaving) {
        // 연결은 나갈 때 이미 끊었다
        state.outbox.push({ type: "cashout", seatId: seat.seatId!, chips: seat.stack });
        state.seats.splice(i, 1);
      } else if (seat.stack < BLACKJACK.minBet) this.removeSeat(i, "busted");
    }
    this.out.changed = true;
    if (this.shutIfEmpty()) return;
    state.roundNo++;
    this.openBetting();
    this.announce();
  }

  // ───────── 시간 ─────────

  private disconnectDeadlines(): { userId: number; at: number }[] {
    return this.humans().flatMap((s) =>
      s.disconnectedAt !== null && !s.leaving ? [{ userId: s.userId!, at: s.disconnectedAt + TIMING.disconnectGraceMs }] : [],
    );
  }

  nextWakeAt(): number | null {
    const { state } = this;
    if (state.closed) return null;
    const times = [state.deadline, state.botAt, state.nextRoundAt, state.deadline === null ? state.idleAt : null]
      .filter((t): t is number => t !== null)
      .concat(this.disconnectDeadlines().map((d) => d.at));
    return times.length ? Math.min(...times) : null;
  }

  tick(): void {
    const { state } = this;
    if (state.closed) return;
    for (const d of this.disconnectDeadlines()) if (this.now >= d.at) this.leave(d.userId, "disconnected");
    if (state.closed) return;
    if (state.phase === "result") {
      if (state.nextRoundAt !== null && this.now >= state.nextRoundAt) this.nextRound();
    } else if (state.phase === "betting") {
      if (state.deadline !== null && this.now >= state.deadline) this.betTimeout();
      else if (state.deadline === null && state.idleAt !== null && this.now >= state.idleAt) this.close("sitout");
    } else if (state.phase === "insurance") {
      if (state.deadline !== null && this.now >= state.deadline) this.insuranceTimeout();
    } else if (state.botAt !== null && this.now >= state.botAt) {
      const seat = state.seats[state.turn!]!;
      this.apply(state.turn!, chooseDealerGameMove(seat.hands[activeHand(seat.hands)]!.cards, state.dealer[0]!, this.movesFor(seat)));
    } else if (state.deadline !== null && this.now >= state.deadline) this.apply(state.turn!, "stand");
  }

  // ───────── 화면 ─────────

  handle(userId: number, message: Record<string, unknown>): string | null {
    if (message.t === "bet") return this.bet(userId, message.roundNo, message.amount);
    if (message.t === "act") return this.act(userId, message.version, message.move);
    if (message.t === "leave") this.leave(userId);
    return null;
  }

  /** 덱과, 판이 끝나기 전의 딜러 뒷면 카드는 넣지 않는다 */
  viewFor(userId: number): BlackjackTableView | null {
    const { state } = this;
    const me = this.indexOf(userId);
    const mine = state.seats[me];
    if (!mine) return null;
    const hidden = state.phase === "playing" || state.phase === "insurance";
    const dealer = hidden ? state.dealer.slice(0, 1) : state.dealer;
    return {
      tableId: state.id,
      mode: state.mode,
      title: state.title,
      phase: state.phase,
      roundNo: state.roundNo,
      version: state.version,
      dealer: dealer.slice(),
      dealerHidden: hidden,
      dealerTotal: handValue(dealer).total,
      seats: state.seats.map((s) => ({
        name: s.name,
        isBot: s.userId === null,
        connected: s.connected,
        stack: s.userId === null ? null : s.stack,
        bet: s.hands.length ? handBets(s.hands) : s.bet,
        hands: s.hands.map((hand) => ({
          cards: hand.cards.slice(),
          total: handValue(hand.cards).total,
          bet: hand.bet,
          outcome: hand.outcome,
          payout: state.phase === "result" ? payoutOf(hand.bet, hand.outcome) : 0,
        })),
        active: activeHand(s.hands) < 0 ? null : activeHand(s.hands),
        insurance: s.insurance,
        payout: s.payout,
      })),
      turn: state.turn,
      you: {
        seat: me,
        stack: mine.stack,
        moves:
          state.phase === "insurance" && mine.insurance === null
            ? insuranceMoves(mine.bet, mine.stack)
            : state.phase === "playing" && state.turn === me
              ? this.movesFor(mine)
              : [],
      },
      deadline: state.deadline,
      serverNow: this.now,
    };
  }
}
