/**
 * 원카드 방 운영(참가, 타이머, 이탈, AI, "원카드" 외치기). 한 방에서 한 판만 한다.
 * Cloudflare에 의존하지 않는다. 저장·전송·알람은 onecard-table.ts가 담당한다.
 */
import { cardToString, type Card, type RandomInt } from "../shared/cards.ts";
import {
  BLACK_JOKER, COLOR_JOKER, canPlay, chooseBotMove, drawCards, forfeit, penalize, playCard, startOneCard,
  type OneCardState, type OneCardStep,
} from "../shared/onecard.ts";
import type { CloseReason, OneCardLog, OneCardMode, OneCardView } from "../shared/protocol.ts";
import { BOT, ONECARD, TIMING } from "../shared/rules.ts";
import type { GameOutput, GameRoom } from "./game-table.ts";

export interface OneCardSeat {
  userId: number | null;
  /** Lobby의 참가 기록 (칩 정산용). AI는 null */
  seatId: string | null;
  name: string;
  connected: boolean;
  disconnectedAt: number | null;
  timeouts: number;
  /** 플레이 시간을 이미 더했는지 */
  counted?: boolean;
}

export type OneCardOutbox =
  /** 판이 끝나기 전에 빠짐. refund면 맡긴 칩을 돌려준다 */
  | { type: "leave"; seatId: string; refund: boolean }
  /** 판이 끝남. 사람이 이겼으면 그 참가 기록, AI가 이겼으면 null */
  | { type: "finish"; winnerSeatId: string | null }
  /** 승부 없이 닫힘. 남은 사람에게 돌려준다 */
  | { type: "abort" }
  /** 서버 플레이 통계. 판마다 한 번 */
  | { type: "play"; ms: number; turns: number }
  | { type: "room"; host: string; started: boolean; players: number };

export interface OneCardRoomState {
  id: string;
  mode: OneCardMode;
  stake: number;
  title: string;
  hostUserId: number;
  botCount: number;
  /** 시작한 뒤에는 순서가 game.players와 같고 바뀌지 않는다 */
  seats: OneCardSeat[];
  game: OneCardState | null;
  deadline: number | null;
  botAt: number | null;
  /** 손패가 한 장 남아 외치기를 기다리는 사람. botAt은 AI가 외치는 시각 */
  call: { seat: number; botAt: number; caller: number | null } | null;
  log: OneCardLog[];
  nextLogId: number;
  result: OneCardView["result"];
  closed: boolean;
  outbox: OneCardOutbox[];
  /** 마지막으로 Lobby에 알린 방 정보 */
  announced: string;
  /** 플레이 통계: 시작 시각, 사람들의 시간 합, 사람의 턴 수 */
  startedAt: number | null;
  playMs: number;
  turns: number;
}

export interface OneCardDeps {
  now: () => number;
  randomInt: RandomInt;
}

export function createOneCardState(options: {
  id: string;
  mode: OneCardMode;
  stake: number;
  title: string;
  hostUserId: number;
  botCount: number;
}): OneCardRoomState {
  return {
    ...options,
    seats: [],
    game: null,
    deadline: null,
    botAt: null,
    call: null,
    log: [],
    nextLogId: 1,
    result: null,
    closed: false,
    outbox: [],
    announced: "",
    startedAt: null,
    playMs: 0,
    turns: 0,
  };
}

const SUIT_MARKS: Record<string, string> = { s: "♠", h: "♥", d: "♦", c: "♣" };

/** 진행 기록에 적는 카드 이름 */
function cardName(card: Card): string {
  if (card === BLACK_JOKER || card === COLOR_JOKER) return card === COLOR_JOKER ? "컬러 조커" : "흑백 조커";
  const text = cardToString(card);
  return SUIT_MARKS[text.charAt(1)] + (text.charAt(0) === "T" ? "10" : text.charAt(0));
}

const between = (randomInt: RandomInt, min: number, max: number) => min + randomInt(max - min + 1);

export class OneCardRoom implements GameRoom<OneCardRoomState> {
  state: OneCardRoomState;
  private deps: OneCardDeps;
  private out: GameOutput = { changed: false, kicked: [] };

  constructor(state: OneCardRoomState, deps: OneCardDeps) {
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

  seatOfUser(userId: number): number {
    return this.state.seats.findIndex((s) => s.userId === userId);
  }

  private isBot(index: number): boolean {
    return this.state.seats[index]!.userId === null;
  }

  private log(text: string): void {
    this.state.log.push({ id: this.state.nextLogId++, text });
    if (this.state.log.length > ONECARD.logSize) this.state.log.shift();
  }

  // ───────── 참가·접속 ─────────

  join(info: { userId: number; seatId: string; name: string }): boolean {
    const { state } = this;
    if (state.closed || state.game || this.seatOfUser(info.userId) >= 0) return false;
    if (state.seats.length >= (state.mode === "ai" ? 1 : ONECARD.maxPlayers)) return false;
    state.seats.push({ ...info, connected: false, disconnectedAt: this.now, timeouts: 0 });
    this.announce();
    this.out.changed = true;
    return true;
  }

  canConnect(userId: number): boolean {
    return !this.state.closed && this.seatOfUser(userId) >= 0;
  }

  connect(userId: number): boolean {
    const seat = this.state.seats[this.seatOfUser(userId)];
    if (!seat || this.state.closed) return false;
    seat.connected = true;
    seat.disconnectedAt = null;
    // AI전은 내가 들어온 뒤에 시작한다. 접속에 실패하면 칩을 돌려받는다
    if (this.state.mode === "ai" && !this.state.game) this.begin();
    this.out.changed = true;
    return true;
  }

  disconnect(userId: number): void {
    const seat = this.state.seats[this.seatOfUser(userId)];
    if (!seat?.connected) return;
    seat.connected = false;
    seat.disconnectedAt = this.now;
    this.out.changed = true;
  }

  private announce(): void {
    const { state } = this;
    if (state.mode !== "room" || state.closed) return;
    const host = state.seats.find((s) => s.userId === state.hostUserId)?.name ?? "";
    const players = state.game ? state.game.players.filter((p) => !p.out).length : state.seats.length;
    const key = `${host}|${state.game !== null}|${players}`;
    if (key === state.announced) return;
    state.announced = key;
    state.outbox.push({ type: "room", host, started: state.game !== null, players });
  }

  // ───────── 시작·종료 ─────────

  start(userId: number): string | null {
    const { state } = this;
    if (state.closed || state.game) return "이미 시작했습니다";
    if (state.hostUserId !== userId) return "방장만 시작할 수 있습니다";
    if (state.seats.length < ONECARD.minPlayers) return `${ONECARD.minPlayers}명부터 시작할 수 있습니다`;
    if (state.seats.some((s) => !s.connected)) return "연결이 끊긴 사람이 있습니다. 잠시 후 다시 시도하세요";
    this.begin();
    return null;
  }

  private begin(): void {
    const { state, deps } = this;
    const used = new Set(state.seats.map((s) => s.name));
    for (let i = 0; i < state.botCount; i++) {
      const free = BOT.names.filter((n) => !used.has(n));
      const name = free[deps.randomInt(free.length)] ?? `돈까스${i + 1}`;
      used.add(name);
      state.seats.push({ userId: null, seatId: null, name, connected: true, disconnectedAt: null, timeouts: 0 });
    }
    // AI전은 항상 사람이 먼저
    state.startedAt = this.now;
    state.game = startOneCard(state.seats.length, deps.randomInt, state.mode === "ai" ? 0 : deps.randomInt(state.seats.length));
    this.log(`게임을 시작합니다. ${state.seats[state.game.turn]!.name} 님부터`);
    this.beginTurn();
    this.announce();
    this.out.changed = true;
  }

  private prize(): number {
    const { state } = this;
    if (state.mode === "ai") return Math.floor((state.stake * ONECARD.aiPayoutPercent[state.botCount]!) / 100);
    // 시작한 인원이 모두 맡긴 칩
    return state.stake * state.seats.length;
  }

  private finish(winner: number): void {
    const { state } = this;
    const seat = state.seats[winner]!;
    state.result = { winnerSeat: winner, winnerName: seat.name, prize: this.isBot(winner) ? 0 : this.prize() };
    this.stop({ type: "finish", winnerSeatId: seat.seatId });
  }

  /** 사람이 판에서 빠지거나 판이 끝날 때, 그때까지의 시간을 한 번만 더한다 */
  private countPlay(index: number): void {
    const seat = this.state.seats[index]!;
    if (seat.counted || seat.userId === null || this.state.startedAt === null) return;
    seat.counted = true;
    this.state.playMs += this.now - this.state.startedAt;
  }

  private stop(last: OneCardOutbox): void {
    const { state } = this;
    state.seats.forEach((_, i) => this.countPlay(i));
    if (state.playMs > 0 || state.turns > 0) state.outbox.push({ type: "play", ms: state.playMs, turns: state.turns });
    state.closed = true;
    state.deadline = state.botAt = null;
    state.call = null;
    state.outbox.push(last);
    this.out.changed = true;
  }

  /** 관리자가 닫거나 점검할 때. 승부 없이 돌려준다 */
  close(reason: CloseReason): void {
    if (this.state.closed) return;
    this.stop({ type: "abort" });
    for (const s of this.state.seats) if (s.userId !== null) this.out.kicked.push({ userId: s.userId, reason });
  }

  /** 시작 전에는 칩을 돌려받고 나간다. 시작한 뒤에는 맡긴 칩을 포기한다 */
  leave(userId: number, reason: CloseReason = "left"): void {
    const { state } = this;
    const index = this.seatOfUser(userId);
    if (index < 0 || state.closed) return;
    const seat = state.seats[index]!;
    this.out.kicked.push({ userId, reason });
    this.out.changed = true;
    if (!state.game) {
      state.seats.splice(index, 1);
      state.outbox.push({ type: "leave", seatId: seat.seatId!, refund: true });
      if (!state.seats.length) return this.stop({ type: "abort" });
      if (state.hostUserId === userId) state.hostUserId = state.seats[0]!.userId!;
      return this.announce();
    }
    // AI전에서 내가 빠지면 판이 끝난다
    if (state.mode === "ai") return this.stop({ type: "finish", winnerSeatId: null });
    if (state.game.players[index]!.out) return;
    state.outbox.push({ type: "leave", seatId: seat.seatId!, refund: false });
    this.countPlay(index);
    this.log(`${seat.name} 님이 나갔습니다`);
    // 자리는 순서를 지키려고 남기고, 다시 들어오지 못하게 번호만 지운다
    const wasTurn = state.game.turn === index;
    const step = forfeit(state.game, index);
    seat.userId = -userId;
    seat.connected = false;
    seat.disconnectedAt = null;
    if (state.call?.seat === index) state.call = null;
    this.apply(step, wasTurn);
  }

  // ───────── 진행 ─────────

  private beginTurn(): void {
    const { state, deps } = this;
    const turn = state.game!.turn;
    state.deadline = this.now + ONECARD.turnMs;
    state.botAt = null;
    if (this.isBot(turn)) {
      state.botAt = this.now + between(deps.randomInt, TIMING.botDelayMinMs, TIMING.botDelayMaxMs);
      // AI는 외치기가 끝난 뒤에 둔다
      if (state.call) state.botAt = Math.max(state.botAt, state.call.botAt + 500);
    }
  }

  private apply(step: OneCardStep, newTurn: boolean): void {
    const { state } = this;
    state.game = step.state;
    const name = (i: number) => state.seats[i]!.name;
    for (const e of step.events) {
      if (e.type === "draw") this.log(`${name(e.player)} 님이 ${e.count}장을 받았습니다`);
      else if (e.type === "bankrupt") {
        this.log(`${name(e.player)} 님 파산 (${ONECARD.bankruptAt}장 이상)`);
        const seat = state.seats[e.player]!;
        this.countPlay(e.player);
        if (state.call?.seat === e.player) state.call = null;
        if (state.mode === "room" && seat.userId !== null && seat.userId > 0) {
          // 파산한 사람의 칩은 상금에 남고, 그 사람은 다른 게임을 할 수 있다
          state.outbox.push({ type: "leave", seatId: seat.seatId!, refund: false });
        }
      } else if (e.type === "win") this.log(`${name(e.player)} 님 승리!`);
    }
    this.out.changed = true;
    if (state.game.winner !== null) return this.finish(state.game.winner);
    // AI전에서 내가 파산하면 AI끼리 더 두지 않는다
    if (state.mode === "ai" && state.game.players[0]!.out) {
      state.result = { winnerSeat: -1, winnerName: "AI", prize: 0 };
      return this.stop({ type: "finish", winnerSeatId: null });
    }
    if (newTurn) this.beginTurn();
    this.announce();
  }

  /** 낸 사람이 아니면 null, 아니면 보여줄 오류 */
  private act(index: number, move: { card: Card; suit?: number } | null): string | null {
    const { state, deps } = this;
    const before = state.game!;
    const step = move ? playCard(before, index, move.card, move.suit) : drawCards(before, index, deps.randomInt);
    if (!step) return "지금은 낼 수 없는 카드입니다";
    if (!this.isBot(index)) state.turns++;
    // 다음 행동이 나오면 외치기 기회는 끝난다
    state.call = null;
    const played = step.events.find((e) => e.type === "play");
    if (played?.type === "play") {
      const changed = played.suit === null ? "" : ` → 무늬 ${["♠", "♥", "♦", "♣"][played.suit]}`;
      this.log(`${state.seats[index]!.name} 님: ${cardName(played.card)}${changed}`);
    }
    const left = step.state.players[index]!.hand.length;
    if (played && left === 1 && step.state.winner === null) {
      state.call = {
        seat: index,
        botAt: this.now + between(deps.randomInt, ONECARD.botCallMinMs, ONECARD.botCallMaxMs),
        caller: null,
      };
    }
    this.apply(step, true);
    return null;
  }

  private myTurn(userId: number, turnNo: unknown): number | null {
    const index = this.seatOfUser(userId);
    const { game, closed } = this.state;
    return !closed && game && index >= 0 && game.turn === index && game.turnNo === turnNo ? index : null;
  }

  play(userId: number, turnNo: unknown, card: unknown, suit?: unknown): string | null {
    const index = this.myTurn(userId, turnNo);
    if (index === null) return "지금은 할 수 없습니다";
    if (!Number.isInteger(card)) return "잘못된 카드입니다";
    const error = this.act(index, { card: card as Card, suit: suit as number | undefined });
    if (!error) this.state.seats[index]!.timeouts = 0;
    return error;
  }

  draw(userId: number, turnNo: unknown): string | null {
    const index = this.myTurn(userId, turnNo);
    if (index === null) return "지금은 할 수 없습니다";
    this.state.seats[index]!.timeouts = 0;
    return this.act(index, null);
  }

  /** "원카드!". 본인이 먼저 외치면 안전하고, 다른 사람이 먼저 외치면 벌칙 */
  shout(userId: number): void {
    const index = this.seatOfUser(userId);
    const { call, game, closed } = this.state;
    if (closed || !call || !game || index < 0 || game.players[index]!.out) return;
    this.resolveCall(index);
  }

  private resolveCall(caller: number): void {
    const { state, deps } = this;
    const target = state.call!.seat;
    state.call = null;
    this.out.changed = true;
    if (caller === target) return this.log(`${state.seats[target]!.name}: "원카드!"`);
    this.log(`${state.seats[caller]!.name} 님이 먼저 "원카드!"를 외쳤습니다`);
    this.apply(penalize(state.game!, target, deps.randomInt), false);
  }

  // ───────── 시간 ─────────

  nextWakeAt(): number | null {
    const { state } = this;
    if (state.closed) return null;
    const times: number[] = [];
    if (!state.game) {
      for (const s of state.seats) if (s.disconnectedAt !== null) times.push(s.disconnectedAt + TIMING.disconnectGraceMs);
    } else {
      if (state.deadline !== null) times.push(state.deadline);
      if (state.botAt !== null) times.push(state.botAt);
      if (state.call) times.push(state.call.botAt);
    }
    return times.length ? Math.min(...times) : null;
  }

  tick(): void {
    const { state } = this;
    if (state.closed) return;
    if (!state.game) {
      for (const s of state.seats.slice()) {
        if (s.disconnectedAt !== null && this.now >= s.disconnectedAt + TIMING.disconnectGraceMs) this.leave(s.userId!, "disconnected");
      }
      return;
    }
    if (state.call && this.now >= state.call.botAt) return this.botCall();
    const game = state.game;
    if (state.botAt !== null && this.now >= state.botAt) return this.botMove(game);
    if (state.deadline !== null && this.now >= state.deadline) this.timeout(game.turn);
  }

  /** AI가 한 명이라도 있으면, 정해진 시각에 외친다 */
  private botCall(): void {
    const { state, deps } = this;
    const call = state.call!;
    const bots = state.seats.flatMap((_, i) => (this.isBot(i) && !state.game!.players[i]!.out ? [i] : []));
    if (!bots.length) {
      call.botAt = Number.MAX_SAFE_INTEGER;
      return;
    }
    this.resolveCall(bots.includes(call.seat) ? call.seat : bots[deps.randomInt(bots.length)]!);
  }

  private botMove(game: OneCardState): void {
    const index = game.turn;
    let next = index;
    do next = (next + game.dir + game.players.length) % game.players.length;
    while (game.players[next]!.out);
    const choice = chooseBotMove({
      hand: game.players[index]!.hand,
      top: game.top,
      suit: game.suit,
      attack: game.attack,
      nextCount: game.players[next]!.hand.length,
    });
    this.act(index, choice.type === "play" ? { card: choice.card, suit: choice.suit } : null);
  }

  /** 시간이 지나면 자동으로 받는다. 연달아 넘기면 내보낸다 */
  private timeout(index: number): void {
    const seat = this.state.seats[index]!;
    seat.timeouts++;
    if (seat.timeouts >= ONECARD.timeoutsToForfeit && seat.userId !== null) return this.leave(seat.userId, "sitout");
    this.act(index, null);
  }

  // ───────── 화면 ─────────

  handle(userId: number, message: Record<string, unknown>): string | null {
    if (message.t === "play") return this.play(userId, message.turnNo, message.card, message.suit);
    if (message.t === "draw") return this.draw(userId, message.turnNo);
    if (message.t === "start") return this.start(userId);
    if (message.t === "call") this.shout(userId);
    if (message.t === "leave") this.leave(userId);
    return null;
  }

  /** 다른 사람의 손패와 덱은 넣지 않는다 */
  viewFor(userId: number): OneCardView | null {
    const { state } = this;
    const me = this.seatOfUser(userId);
    if (me < 0) return null;
    const game = state.game;
    const myTurn = !state.closed && game?.turn === me;
    const hand = game?.players[me]!.hand ?? [];
    return {
      tableId: state.id,
      mode: state.mode,
      title: state.title,
      stake: state.stake,
      prize: game || state.mode === "ai" ? this.prize() : state.stake * state.seats.length,
      waiting: game === null,
      canStart: !game && state.mode === "room" && state.hostUserId === userId && state.seats.length >= ONECARD.minPlayers,
      seats: state.seats.map((s, i) => ({
        name: s.name,
        isBot: this.isBot(i),
        isHost: state.mode === "room" && s.userId === state.hostUserId,
        connected: s.connected,
        count: game?.players[i]!.hand.length ?? 0,
        out: game?.players[i]!.out ?? false,
      })),
      you: { seat: me, hand: hand.slice(), playable: myTurn ? hand.filter((c) => canPlay(game!, c)) : [] },
      table: game
        ? { top: game.top, suit: game.suit, attack: game.attack, dir: game.dir, turn: game.turn, turnNo: game.turnNo, deckCount: game.deck.length }
        : null,
      callSeat: state.call?.seat ?? null,
      deadline: state.deadline,
      log: state.log,
      result: state.result,
      serverNow: this.now,
    };
  }
}
