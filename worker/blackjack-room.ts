/**
 * 블랙잭 테이블 운영(베팅, 차례, 딜러, 이탈, AI). 같은 딜러를 상대하고 칩은 각자 정산한다.
 * Cloudflare에 의존하지 않는다. 저장·전송·알람은 game-table.ts가 담당한다.
 */
import { chooseDealerGameMove, compareHands, handValue, isBet, isNatural, payoutOf, type BlackjackMove, type BlackjackOutcome } from "../shared/blackjack.ts";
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
  /** 이번 판에 건 칩. 0이면 이번 판에 참여하지 않는다 */
  bet: number;
  hand: Card[];
  done: boolean;
  outcome: BlackjackOutcome | null;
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
  phase: "betting" | "playing" | "result";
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
  hand: [],
  done: false,
  outcome: null,
  payout: 0,
});

export class BlackjackRoom implements GameRoom<BlackjackRoomState> {
  state: BlackjackRoomState;
  private deps: BlackjackDeps;
  private out: GameOutput = { changed: false, kicked: [] };

  constructor(state: BlackjackRoomState, deps: BlackjackDeps) {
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
    if (state.phase === "playing" && seat.bet > 0) {
      // 건 칩은 판에 남는다. 남은 차례는 스탠드로 처리하고 판이 끝나면 정산해 돌려준다
      seat.leaving = reason;
      seat.connected = false;
      seat.disconnectedAt = null;
      this.out.kicked.push({ userId, reason });
      this.out.changed = true;
      if (state.turn === index) this.stand(index);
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
      const chips = seat.stack + (state.phase === "result" ? 0 : seat.bet);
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
      Object.assign(seat, { hand: [], done: false, outcome: null, payout: 0, bet: 0 });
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
    state.dealer = [state.deck.shift()!, state.deck.shift()!];
    for (const seat of state.seats) {
      if (!seat.bet) continue;
      seat.hand = [state.deck.shift()!, state.deck.shift()!];
      seat.done = isNatural(seat.hand);
    }
    state.version++;
    this.out.changed = true;
    // 딜러의 블랙잭은 받자마자 확인한다
    if (isNatural(state.dealer)) return this.settle();
    this.advance(-1);
  }

  /** from 다음에서 아직 할 일이 있는 자리로. 없으면 딜러 차례 */
  private advance(from: number): void {
    const { state } = this;
    const next = state.seats.findIndex((s, i) => i > from && s.bet > 0 && !s.done);
    if (next < 0) return this.dealerPlay();
    state.turn = next;
    if (state.seats[next]!.leaving) return this.stand(next);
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

  private stand(index: number): void {
    this.countTurn(index);
    this.state.seats[index]!.done = true;
    this.state.version++;
    this.out.changed = true;
    this.advance(index);
  }

  private apply(index: number, move: BlackjackMove): void {
    const { state } = this;
    const seat = state.seats[index]!;
    if (move === "stand") return this.stand(index);
    this.countTurn(index);
    if (move === "double") {
      if (seat.userId !== null) seat.stack -= seat.bet;
      seat.bet *= 2;
    }
    seat.hand.push(state.deck.shift()!);
    state.version++;
    this.out.changed = true;
    if (move === "double" || handValue(seat.hand).total >= 21) {
      seat.done = true;
      return this.advance(index);
    }
    this.beginTurn();
  }

  private canDouble(seat: BlackjackSeat): boolean {
    return seat.hand.length === 2 && (seat.userId === null || seat.stack >= seat.bet);
  }

  act(userId: number, version: unknown, move: unknown): string | null {
    const { state } = this;
    const index = this.indexOf(userId);
    if (state.closed || state.phase !== "playing" || index < 0 || state.turn !== index || version !== state.version) {
      return "지금은 할 수 없습니다";
    }
    if (move !== "hit" && move !== "stand" && move !== "double") return "잘못된 행동입니다";
    if (move === "double" && !this.canDouble(state.seats[index]!)) return "더블할 수 없습니다";
    this.apply(index, move);
    return null;
  }

  private dealerPlay(): void {
    const { state } = this;
    // 모두 넘쳤거나 블랙잭이면 딜러는 더 뽑지 않는다
    const contested = state.seats.some((s) => s.bet > 0 && handValue(s.hand).total <= 21 && !isNatural(s.hand));
    while (contested && handValue(state.dealer).total < BLACKJACK.dealerStandsOn) state.dealer.push(state.deck.shift()!);
    this.settle();
  }

  private settle(): void {
    const { state } = this;
    state.phase = "result";
    state.turn = state.deadline = state.botAt = null;
    state.nextRoundAt = this.now + BLACKJACK_TABLE.resultMs;
    for (const seat of state.seats) {
      if (!seat.bet) continue;
      seat.done = true;
      seat.outcome = compareHands(seat.hand, state.dealer);
      seat.payout = payoutOf(seat.bet, seat.outcome);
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
    } else if (state.botAt !== null && this.now >= state.botAt) {
      const seat = state.seats[state.turn!]!;
      this.apply(state.turn!, chooseDealerGameMove(seat.hand, state.dealer[0]!, this.canDouble(seat)));
    } else if (state.deadline !== null && this.now >= state.deadline) this.stand(state.turn!);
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
    const hidden = state.phase === "playing";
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
        bet: s.bet,
        hand: s.hand.slice(),
        total: handValue(s.hand).total,
        outcome: s.outcome,
        payout: s.payout,
      })),
      turn: state.turn,
      you: {
        seat: me,
        stack: mine.stack,
        canDouble: hidden && state.turn === me && this.canDouble(mine),
      },
      deadline: state.deadline,
      serverNow: this.now,
    };
  }
}
