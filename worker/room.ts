/**
 * 테이블 운영 규칙(착석, 타이머, 이탈, 재연결, 다음 핸드).
 * Cloudflare에 의존하지 않으므로 가짜 시계로 테스트할 수 있다.
 * 저장·전송·알람은 table.ts가 담당한다.
 */
import { botViewFor, decide, observeHand, type BotMemory } from "../shared/bot.ts";
import { fullDeck, shuffle, type RandomInt } from "../shared/cards.ts";
import {
  EngineError,
  applyAction,
  computePots,
  forceFold,
  legalActions,
  startHand,
  type Action,
  type HandEvent,
  type HandState,
  type Step,
} from "../shared/engine.ts";
import type { ChatLine, CloseReason, Difficulty, ResultView, SeatView, TableMode, TableView } from "../shared/protocol.ts";
import { BLIND_LEVELS, BOT, BUYIN_MAX_BB, CHAT, EMOTES, MAX_SEATS, PLAY_STATS, ROOM, TIMING } from "../shared/rules.ts";

export interface RoomPlayer {
  seat: number;
  /** 사람은 "u:번호", 봇은 "b:번호" */
  id: string;
  userId: number | null;
  /** Lobby의 착석 기록 (칩 반환용). 봇은 null */
  seatId: string | null;
  name: string;
  stack: number;
  /** 가지고 앉은 칩. 다음 판에는 이보다 많이 들고 갈 수 없다. 예전 저장본에는 없다 */
  buyin?: number;
  /** 이번 판을 시작하며 잔고로 옮긴 칩 */
  banked?: number;
  bot: Difficulty | null;
  connected: boolean;
  disconnectedAt: number | null;
  sitOutSince: number | null;
  timeouts: number;
  timebankMs: number;
  /** 이번 핸드가 끝나면 내보낸다 */
  leaving: CloseReason | null;
  lastEmoteAt: number;
  lastChatAt?: number;
  /** 이 번호의 판이 진행되는 동안에는 채팅할 수 없다 (판 중간에 들어온 사람) */
  mutedHand?: number;
}

export interface HandReport {
  key: string;
  tableId: string;
  mode: TableMode;
  level: number;
  endedAt: number;
  players: {
    userId: number;
    seatId: string;
    seat: number;
    /** 핸드가 끝난 뒤 테이블 위 칩 */
    stack: number;
    net: number;
    won: boolean;
    potWon: number;
    /** 쇼다운까지 간 경우의 족보 */
    hand: { score: number; name: string } | null;
  }[];
  /** 서버 플레이 통계에 더할 값. 예전에 저장해 둔 보고에는 없다 */
  play?: { ms: number; turns: number };
  history: {
    blinds: { sb: number; bb: number };
    button: number;
    seats: { seat: number; name: string; stack: number }[];
    events: HandEvent[];
  };
}

export type Outbox =
  | { type: "cashout"; seatId: string; chips: number }
  /** 바이인을 넘는 칩을 앉은 채로 잔고에 옮긴다 */
  | { type: "excess"; seatId: string; chips: number; handNo: number }
  | { type: "report"; report: HandReport; requests: number }
  /** 방 목록에 보여줄 정보가 바뀜 */
  | { type: "room"; host: string; started: boolean; bots: number }
  | { type: "closed"; requests: number };

export interface RoomState {
  id: string;
  mode: TableMode;
  level: number;
  difficulty: Difficulty;
  players: RoomPlayer[];
  hand: HandState | null;
  handNo: number;
  button: number | null;
  /** 이번 핸드 참가자 (도중에 나가도 기록할 수 있게) */
  roster: { seat: number; id: string; userId: number | null; seatId: string | null; name: string }[];
  history: HandEvent[];
  lastActions: Record<number, SeatView["lastAction"]>;
  /** 어려움 난이도 봇이 쓰는 상대 성향 기록 */
  memory: BotMemory;
  turn: TableView["turn"];
  botActAt: number | null;
  nextHandAt: number | null;
  /** 칩을 다 잃은 사람을 내보낼 시각 (마지막 결과를 보여준 뒤) */
  bustAt: number | null;
  /** 방 모드에서만 쓴다 */
  title?: string;
  locked?: boolean;
  hostUserId?: number | null;
  /** 한 차례 제한 시간(초). 없으면 기본값 */
  turnSeconds?: number;
  /** 관전 허가를 받은 사람. 예전 저장본에는 없다 */
  watchers?: { userId: number; connected: boolean; name?: string; lastChatAt?: number }[];
  chat?: ChatLine[];
  nextChatId?: number;
  /** 방장이 시작하기 전. 없으면(AI 대전) 바로 진행한다 */
  waiting?: boolean;
  /** 마지막으로 Lobby에 알린 방 정보 */
  announced?: string;
  /** 플레이 통계: 이번 핸드의 시간을 세기 시작한 시각, 앞 핸드가 끝난 시각, 아직 보고하지 않은 사람의 턴 수 */
  countFrom?: number;
  lastHandEndAt?: number;
  handTurns?: number;
  /** 이번 핸드 뒤에 테이블을 닫는다 */
  closing: CloseReason | null;
  closed: boolean;
  outbox: Outbox[];
  nextBotNo: number;
  /** 요청 수 추정용 (수신 메시지·알람) */
  usage: { messages: number; alarms: number };
}

export interface Deps {
  now: () => number;
  randomInt: RandomInt;
}

/** 방금 처리한 결과로 table.ts가 전송할 것들 */
export interface Output {
  events: HandEvent[];
  kicked: { userId: number; reason: CloseReason }[];
  /** 내보낼 관전자 */
  dismissed: { userId: number; reason: CloseReason }[];
  emotes: { seat: number; id: number }[];
  chats: ChatLine[];
  changed: boolean;
}

const emptyOutput = (): Output => ({ events: [], kicked: [], dismissed: [], emotes: [], chats: [], changed: false });

export interface RoomOptions {
  title: string;
  locked: boolean;
  hostUserId: number;
  turnSeconds?: number;
}

export function createRoomState(opts: {
  id: string;
  mode: TableMode;
  level: number;
  difficulty: Difficulty;
  room?: RoomOptions;
}): RoomState {
  const { room, ...rest } = opts;
  return {
    ...rest,
    ...(room ? { ...room, waiting: true } : {}),
    players: [],
    hand: null,
    handNo: 0,
    button: null,
    roster: [],
    history: [],
    lastActions: {},
    memory: {},
    turn: null,
    botActAt: null,
    nextHandAt: null,
    bustAt: null,
    closing: null,
    closed: false,
    outbox: [],
    nextBotNo: 1,
    usage: { messages: 0, alarms: 0 },
  };
}

export class Room {
  state: RoomState;
  private deps: Deps;
  private out: Output = emptyOutput();

  constructor(state: RoomState, deps: Deps) {
    this.state = state;
    this.deps = deps;
  }

  takeOutput(): Output {
    const out = this.out;
    this.out = emptyOutput();
    return out;
  }

  private get now(): number {
    return this.deps.now();
  }

  private get blinds() {
    return BLIND_LEVELS[this.state.level]!;
  }

  private get handRunning(): boolean {
    return this.state.hand !== null && this.state.hand.street !== "complete";
  }

  private humans(): RoomPlayer[] {
    return this.state.players.filter((p) => p.bot === null);
  }

  playerByUser(userId: number): RoomPlayer | undefined {
    return this.state.players.find((p) => p.userId === userId);
  }

  /** 진행 중인 핸드에서 이 사람의 상태 */
  private inHand(player: RoomPlayer) {
    return this.state.hand?.players.find((h) => h.id === player.id);
  }

  private freeSeat(): number | null {
    for (let seat = 0; seat < MAX_SEATS; seat++) {
      if (!this.state.players.some((p) => p.seat === seat)) return seat;
    }
    return null;
  }

  private newPlayer(
    fields: Pick<RoomPlayer, "seat" | "id" | "userId" | "seatId" | "name" | "stack" | "bot">,
  ): RoomPlayer {
    return {
      ...fields,
      buyin: fields.stack,
      connected: fields.bot !== null,
      disconnectedAt: fields.bot !== null ? null : this.now,
      sitOutSince: null,
      timeouts: 0,
      timebankMs: TIMING.timebankMaxMs,
      leaving: null,
      lastEmoteAt: 0,
    };
  }

  // ───────── 착석·접속 ─────────

  addHuman(info: { userId: number; seatId: string; name: string; chips: number }): boolean {
    if (this.state.closed || this.state.closing || this.playerByUser(info.userId)) return false;
    const seat = this.freeSeat();
    if (seat === null) return false;
    this.state.players.push(
      this.newPlayer({ seat, id: `u:${info.userId}`, userId: info.userId, seatId: info.seatId, name: info.name, stack: info.chips, bot: null }),
    );
    // 앉은 사람은 더 이상 관전할 수 없다
    this.removeWatcher(info.userId, "joined");
    // 방금까지 관전하며 모두의 패를 봤을 수 있으므로, 진행 중인 판에 대해서는 말할 수 없다
    if (this.handRunning) this.playerByUser(info.userId)!.mutedHand = this.state.handNo;
    this.afterSeatChange();
    if (this.state.waiting) this.keepSeatForHuman();
    return true;
  }

  // ───────── 관전 ─────────

  private spectatorCount(exceptUserId?: number): number {
    return (this.state.watchers ?? []).filter((w) => w.connected && w.userId !== exceptUserId).length;
  }

  /** 관전 허가. 비밀번호 확인은 Lobby가 먼저 한다. 앉아 있는 사람은 받을 수 없다 */
  allowWatcher(userId: number, name = "관전자"): boolean {
    const { state } = this;
    if (state.mode !== "room" || state.closed || state.closing || this.playerByUser(userId)) return false;
    if (this.spectatorCount(userId) >= ROOM.maxSpectators) return false;
    const watchers = (state.watchers ??= []);
    if (!watchers.some((w) => w.userId === userId)) {
      if (watchers.length >= ROOM.spectatorPassLimit) {
        const idle = watchers.findIndex((w) => !w.connected);
        if (idle >= 0) watchers.splice(idle, 1);
      }
      watchers.push({ userId, connected: false, name });
      this.out.changed = true;
    }
    return true;
  }

  isWatcher(userId: number): boolean {
    return !this.state.closed && !this.playerByUser(userId) && !!this.state.watchers?.some((w) => w.userId === userId);
  }

  watcherConnect(userId: number): boolean {
    if (!this.isWatcher(userId) || this.spectatorCount(userId) >= ROOM.maxSpectators) return false;
    this.state.watchers!.find((w) => w.userId === userId)!.connected = true;
    this.out.changed = true;
    return true;
  }

  watcherDisconnect(userId: number): void {
    const watcher = this.state.watchers?.find((w) => w.userId === userId);
    if (!watcher?.connected) return;
    watcher.connected = false;
    this.out.changed = true;
  }

  removeWatcher(userId: number, reason: CloseReason = "left"): void {
    const index = this.state.watchers?.findIndex((w) => w.userId === userId) ?? -1;
    if (index < 0) return;
    this.state.watchers!.splice(index, 1);
    this.out.dismissed.push({ userId, reason });
    this.out.changed = true;
  }

  addBots(count: number, difficulty: Difficulty = this.state.difficulty): number {
    let added = 0;
    for (; added < count; added++) {
      const seat = this.freeSeat();
      if (seat === null || this.state.closed) break;
      const used = new Set(this.state.players.map((p) => p.name));
      const free = BOT.names.filter((n) => !used.has(n));
      const name = free[this.deps.randomInt(free.length)] ?? `돈까스${this.state.nextBotNo}`;
      this.state.players.push(
        this.newPlayer({
          seat,
          id: `b:${this.state.nextBotNo++}`,
          userId: null,
          seatId: null,
          name,
          stack: this.blinds.bb * BUYIN_MAX_BB,
          bot: difficulty,
        }),
      );
    }
    if (added) this.afterSeatChange();
    return added;
  }

  private afterSeatChange(): void {
    this.out.changed = true;
    this.announce();
    this.scheduleNextHand(TIMING.firstHandDelayMs);
  }

  /** AI가 섞인 방이 가득 차면 AI를 하나 빼서 사람 자리를 남긴다 */
  private keepSeatForHuman(): void {
    if (this.state.mode !== "room" || this.state.players.length < MAX_SEATS || this.humans().length < 2) return;
    const bot = this.state.players.find((p) => p.bot !== null);
    if (bot) this.remove(bot, "left");
  }

  /** 방장·시작 여부·AI 수가 바뀌었으면 Lobby에 알린다 */
  private announce(): void {
    if (this.state.title === undefined || this.state.closed) return;
    const info = {
      host: this.humans().find((p) => p.userId === this.state.hostUserId)?.name ?? "",
      started: !this.state.waiting,
      bots: this.state.players.length - this.humans().length,
    };
    const key = JSON.stringify(info);
    // 방을 만드는 중(방장이 앉기 전)에는 알릴 것이 없다
    if (!info.host || key === this.state.announced) return;
    this.state.announced = key;
    this.state.outbox.push({ type: "room", ...info });
  }

  connect(userId: number): boolean {
    const player = this.playerByUser(userId);
    if (!player || player.leaving) return false;
    player.connected = true;
    player.disconnectedAt = null;
    this.out.changed = true;
    this.scheduleNextHand(TIMING.firstHandDelayMs);
    return true;
  }

  disconnect(userId: number): void {
    const player = this.playerByUser(userId);
    if (!player || !player.connected) return;
    player.connected = false;
    player.disconnectedAt = this.now;
    this.out.changed = true;
    if (!this.handRunning) this.scheduleNextHand(TIMING.firstHandDelayMs);
  }

  // ───────── 사용자 요청 ─────────

  /** 거부하면 이유를 돌려준다 */
  action(userId: number, handNo: unknown, seq: unknown, action: unknown): string | null {
    const player = this.playerByUser(userId);
    const hand = this.state.hand;
    if (!player || !hand || !this.handRunning) return "지금은 행동할 수 없습니다";
    // 번호가 다르면 이미 처리했거나 지난 상황에 대한 요청이다
    if (handNo !== hand.handNo || seq !== hand.actionSeq) return "이미 지난 요청입니다";
    if (hand.toAct !== player.seat || this.inHand(player) === undefined) return "차례가 아닙니다";
    if (typeof action !== "object" || action === null) return "알 수 없는 행동";
    let step: Step;
    try {
      step = applyAction(hand, player.seat, action as Action);
    } catch (error) {
      if (error instanceof EngineError) return error.message;
      throw error;
    }
    this.spendTimebank(player);
    player.timeouts = 0;
    this.state.turn = null;
    this.apply(step);
    return null;
  }

  sitIn(userId: number): void {
    const player = this.playerByUser(userId);
    if (!player || player.sitOutSince === null) return;
    player.sitOutSince = null;
    player.timeouts = 0;
    this.out.changed = true;
    this.scheduleNextHand(TIMING.firstHandDelayMs);
  }

  // ───────── 방장 ─────────

  private botCount(): number {
    return this.state.players.length - this.humans().length;
  }

  private canStartRoom(): boolean {
    return !!this.state.waiting && !this.state.closing && this.eligible().length >= ROOM.minPlayers;
  }

  private canAddBot(): boolean {
    return (
      this.state.mode === "room" &&
      !this.state.closed &&
      !this.state.closing &&
      this.botCount() < ROOM.maxBots &&
      // 친구가 들어올 자리 하나는 남긴다
      this.state.players.length < MAX_SEATS - 1
    );
  }

  private canRemoveBot(): boolean {
    return !!this.state.waiting && this.botCount() > 0;
  }

  private isHost(userId: number): boolean {
    return this.state.hostUserId === userId && !!this.playerByUser(userId);
  }

  /** 거부하면 이유를 돌려준다 */
  start(userId: number): string | null {
    if (!this.isHost(userId)) return "방장만 시작할 수 있습니다";
    if (!this.canStartRoom()) return `${ROOM.minPlayers}명 이상일 때 시작할 수 있습니다`;
    this.state.waiting = false;
    this.out.changed = true;
    this.announce();
    this.scheduleNextHand(TIMING.firstHandDelayMs);
    return null;
  }

  addBot(userId: number): string | null {
    if (!this.isHost(userId)) return "방장만 AI를 넣을 수 있습니다";
    if (!this.canAddBot()) return "지금은 AI를 더 넣을 수 없습니다";
    this.addBots(1, ROOM.botDifficulty);
    return null;
  }

  removeBot(userId: number): string | null {
    if (!this.isHost(userId)) return "방장만 AI를 뺄 수 있습니다";
    if (!this.canRemoveBot()) return "지금은 AI를 뺄 수 없습니다";
    // 가장 나중에 들어온 AI부터
    this.remove(this.state.players.filter((p) => p.bot !== null).at(-1)!, "left");
    return null;
  }

  /** 거부하면 이유를 돌려준다. 관전자의 말은 관전자에게만 간다 */
  chat(userId: number, text: unknown, spectator = false): string | null {
    if (this.state.mode !== "room" || this.state.closed) return "채팅할 수 없는 테이블입니다";
    const player = spectator ? undefined : this.playerByUser(userId);
    const watcher = spectator && this.isWatcher(userId) ? this.state.watchers!.find((w) => w.userId === userId) : undefined;
    const sender = player ?? watcher;
    if (!sender || player?.leaving) return "채팅할 수 없습니다";
    // 줄바꿈·제어 문자·글자 방향을 바꾸는 문자는 공백으로
    const clean = typeof text === "string" ? text.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069\s]+/gu, " ").trim() : "";
    if (!clean) return "내용을 입력하세요";
    if (clean.length > CHAT.maxLength) return `채팅은 ${CHAT.maxLength}자까지입니다`;
    if (player && this.handRunning && player.mutedHand === this.state.handNo) return "판 중간에 들어와서, 다음 판부터 채팅할 수 있습니다";
    if (this.now - (sender.lastChatAt ?? 0) < CHAT.cooldownMs) return "조금 천천히 보내 주세요";
    sender.lastChatAt = this.now;
    this.state.nextChatId = (this.state.nextChatId ?? 0) + 1;
    const line: ChatLine = {
      id: this.state.nextChatId,
      name: player ? player.name : (watcher!.name ?? "관전자"),
      seat: player ? player.seat : null,
      spectator,
      text: clean,
    };
    const all = [...(this.state.chat ?? []), line];
    // 한쪽이 많이 말해도 다른 쪽의 대화가 밀려나지 않게 따로 자른다
    const kept = new Set(
      [false, true].flatMap((side) => all.filter((l) => l.spectator === side).slice(-CHAT.historySize)),
    );
    this.state.chat = all.filter((l) => kept.has(l));
    this.out.chats.push(line);
    return null;
  }

  /** 이 사람에게 보여도 되는 지난 대화 */
  chatLog(spectator: boolean): ChatLine[] {
    return (this.state.chat ?? []).filter((l) => spectator || !l.spectator);
  }

  emote(userId: number, id: unknown): void {
    const player = this.playerByUser(userId);
    if (!player || !Number.isInteger(id) || EMOTES[id as number] === undefined) return;
    if (this.now - player.lastEmoteAt < TIMING.emoteCooldownMs) return;
    player.lastEmoteAt = this.now;
    this.out.emotes.push({ seat: player.seat, id: id as number });
  }

  leave(userId: number, reason: CloseReason = "left"): void {
    const player = this.playerByUser(userId);
    if (!player || player.leaving) return;
    const hp = this.inHand(player);

    if (!this.handRunning || !hp) {
      this.remove(player, reason);
      return;
    }
    if (this.state.mode === "ai") {
      // 테이블이 바로 끝난다. 콜 받지 못한 초과분까지는 돌려준다.
      this.settleEarly(player, hp.stack + this.uncalled(player), reason);
      return;
    }
    if (!hp.folded) {
      player.leaving = reason;
      this.out.kicked.push({ userId, reason });
      this.out.changed = true;
      if (this.state.hand!.toAct === player.seat) this.state.turn = null;
      this.apply(forceFold(this.state.hand!, player.seat));
      // 폴드로 핸드가 끝났으면 이미 정산하고 내보냈다
      if (!this.state.players.includes(player) || !this.handRunning) return;
    }
    if (this.uncalled(player) === 0) {
      // 폴드했고 돌려받을 칩도 없으면 최종 칩이 확정됐다
      this.settleEarly(player, this.inHand(player)!.stack, reason);
    } else if (!player.leaving) {
      player.leaving = reason;
      this.out.kicked.push({ userId, reason });
      this.out.changed = true;
    }
    // 그 외에는 콜 여부가 정해져야 하므로 핸드가 끝날 때 반환한다
  }

  /** 아직 아무도 콜하지 않은 내 베팅 */
  private uncalled(player: RoomPlayer): number {
    const hp = this.inHand(player)!;
    const others = this.state.hand!.players.filter((p) => p.id !== hp.id).map((p) => p.committed);
    return Math.max(0, hp.committed - Math.max(0, ...others));
  }

  private settleEarly(player: RoomPlayer, stack: number, reason: CloseReason): void {
    player.stack = stack;
    this.recordAbandoned(player);
    this.remove(player, reason);
  }

  /** 관리자가 계정을 막을 때. 나가기와 같은 방식으로 칩을 정산한다 */
  kick(userId: number): void {
    this.leave(userId, "banned");
  }

  /** 점검·관리자 종료. immediate면 진행 중인 핸드를 없던 일로 하고 낸 칩을 돌려준다. */
  close(reason: CloseReason, immediate: boolean): void {
    if (this.state.closed) return;
    this.state.closing = reason;
    this.out.changed = true;
    if (this.handRunning && !immediate) return;
    if (this.handRunning) {
      // room의 stack은 핸드 시작 시점 값 그대로이므로 그대로 반환하면 된다
      this.state.hand = null;
      this.state.turn = null;
      this.state.botActAt = null;
    }
    this.finish(reason);
  }

  // ───────── 시간 ─────────

  /** 다음에 tick이 필요한 시각 */
  nextWakeAt(): number | null {
    if (this.state.closed) return null;
    const times: number[] = [];
    const { turn, botActAt, nextHandAt } = this.state;
    if (botActAt !== null) times.push(botActAt);
    else if (turn) times.push(turn.deadline);
    if (nextHandAt !== null) times.push(nextHandAt);
    if (this.state.bustAt !== null) times.push(this.state.bustAt);
    for (const p of this.humans()) {
      if (p.leaving) continue;
      if (p.disconnectedAt !== null) times.push(p.disconnectedAt + this.graceFor());
      if (p.sitOutSince !== null) times.push(p.sitOutSince + TIMING.sitOutKickMs);
    }
    return times.length ? Math.min(...times) : null;
  }

  private graceFor(): number {
    return this.state.handNo === 0 ? TIMING.firstConnectGraceMs : TIMING.disconnectGraceMs;
  }

  /** 때가 된 일을 모두 처리한다 */
  tick(): void {
    const now = this.now;
    for (const p of this.humans()) {
      if (this.state.closed) return;
      if (p.leaving) continue;
      if (p.disconnectedAt !== null && now >= p.disconnectedAt + this.graceFor()) {
        this.leave(p.userId!, "disconnected");
      } else if (p.sitOutSince !== null && now >= p.sitOutSince + TIMING.sitOutKickMs) {
        this.leave(p.userId!, "sitout");
      }
    }
    if (this.state.bustAt !== null && now >= this.state.bustAt) {
      this.state.bustAt = null;
      for (const p of this.humans()) if (p.stack === 0 && !this.state.closed) this.remove(p, "busted");
    }
    if (this.state.closed) return;
    if (this.state.botActAt !== null) {
      if (now >= this.state.botActAt) this.botAct();
    } else if (this.state.turn && now >= this.state.turn.deadline) {
      this.timeout();
    }
    if (this.state.nextHandAt !== null && now >= this.state.nextHandAt) this.deal();
  }

  private spendTimebank(player: RoomPlayer): void {
    const turn = this.state.turn;
    if (!turn) return;
    const over = this.now - turn.baseDeadline;
    if (over > 0) player.timebankMs = Math.max(0, player.timebankMs - over);
  }

  private timeout(): void {
    const hand = this.state.hand!;
    const player = this.state.players.find((p) => p.seat === hand.toAct)!;
    const legal = legalActions(hand)!;
    if (player.sitOutSince === null) {
      this.spendTimebank(player);
      player.timeouts++;
      if (player.timeouts >= TIMING.timeoutsToSitOut) player.sitOutSince = this.now;
    }
    this.state.turn = null;
    this.apply(applyAction(hand, player.seat, legal.canCheck ? { type: "check" } : { type: "fold" }));
  }

  private botAct(): void {
    const hand = this.state.hand!;
    const player = this.state.players.find((p) => p.seat === hand.toAct)!;
    this.state.botActAt = null;
    this.state.turn = null;
    const view = botViewFor(hand, player.seat, this.state.history, this.state.memory);
    let step: Step;
    try {
      step = applyAction(hand, player.seat, decide(view, player.bot!, this.deps.randomInt));
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      // 봇 판단에 오류가 있어도 테이블이 멈추지 않게 한다
      console.error("bot action rejected", error.message);
      step = applyAction(hand, player.seat, view.legal.canCheck ? { type: "check" } : { type: "fold" });
    }
    this.apply(step);
  }

  // ───────── 핸드 진행 ─────────

  private eligible(): RoomPlayer[] {
    return this.state.players
      .filter((p) => p.stack > 0 && p.sitOutSince === null && !p.leaving)
      .sort((a, b) => a.seat - b.seat);
  }

  private canStart(): boolean {
    if (this.state.closed || this.state.closing || this.state.waiting) return false;
    const players = this.eligible();
    // 접속한 사람이 없으면 봇끼리 진행하지 않는다
    return players.length >= ROOM.minPlayers && players.some((p) => p.bot === null && p.connected);
  }

  private scheduleNextHand(delayMs: number): void {
    if (this.handRunning) return;
    if (!this.canStart()) this.state.nextHandAt = null;
    else this.state.nextHandAt ??= this.now + delayMs;
  }

  /**
   * 딴 칩 중 바이인을 넘는 만큼은 새 판에 들고 가지 않는다.
   * 결과 화면에는 딴 금액이 그대로 보이도록 다음 판을 시작할 때 옮긴다. 봇의 초과분은 그냥 없앤다.
   */
  private trimStacks(handNo: number): void {
    for (const p of this.state.players) {
      const excess = Math.max(0, p.stack - (p.buyin ?? this.blinds.bb * BUYIN_MAX_BB));
      p.banked = excess;
      if (!excess) continue;
      p.stack -= excess;
      if (p.seatId !== null) this.state.outbox.push({ type: "excess", seatId: p.seatId, chips: excess, handNo });
    }
  }

  private deal(): void {
    this.state.nextHandAt = null;
    if (this.handRunning || !this.canStart()) return;
    this.trimStacks(this.state.handNo + 1);
    const players = this.eligible();
    const previous = this.state.button;
    const button =
      previous === null
        ? players[this.deps.randomInt(players.length)]!.seat
        : (players.find((p) => p.seat > previous) ?? players[0]!).seat;

    for (const p of players) {
      if (this.state.handNo > 0) p.timebankMs = Math.min(TIMING.timebankMaxMs, p.timebankMs + TIMING.timebankRechargeMs);
    }
    this.state.handNo++;
    const last = this.state.lastHandEndAt;
    this.state.countFrom = last !== undefined && this.now - last <= PLAY_STATS.handGapMs ? last : this.now;
    this.state.handTurns = 0;
    this.state.button = button;
    this.state.roster = players.map((p) => ({ seat: p.seat, id: p.id, userId: p.userId, seatId: p.seatId, name: p.name }));
    this.state.history = [];
    this.state.lastActions = {};
    this.state.turn = null;
    this.apply(
      startHand({
        handNo: this.state.handNo,
        players: players.map((p) => ({ seat: p.seat, id: p.id, stack: p.stack })),
        button,
        sb: this.blinds.sb,
        bb: this.blinds.bb,
        deck: shuffle(fullDeck(), this.deps.randomInt),
      }),
    );
  }

  private apply(step: Step): void {
    this.state.hand = step.state;
    this.out.changed = true;
    for (const event of step.events) {
      this.out.events.push(event);
      this.state.history.push(event);
      if (event.type === "action") {
        this.state.lastActions[event.seat] = { action: event.action, to: event.to };
        if (this.state.roster.some((r) => r.seat === event.seat && r.userId !== null)) {
          this.state.handTurns = (this.state.handTurns ?? 0) + 1;
        }
      }
      if (event.type === "street") this.state.lastActions = {};
    }
    if (step.state.street === "complete") this.endHand();
    else this.startTurn();
  }

  private startTurn(): void {
    const seat = this.state.hand!.toAct!;
    // 다른 사람이 이탈해도 같은 사람 차례면 시간은 이어진다
    if (this.state.turn?.seat === seat) return;
    const player = this.state.players.find((p) => p.seat === seat)!;
    const now = this.now;
    if (player.bot !== null) {
      const span = TIMING.botDelayMaxMs - TIMING.botDelayMinMs;
      this.state.botActAt = now + TIMING.botDelayMinMs + this.deps.randomInt(span + 1);
      this.state.turn = { seat, startedAt: now, baseDeadline: this.state.botActAt, deadline: this.state.botActAt };
      return;
    }
    this.state.botActAt = null;
    const actionMs = this.state.turnSeconds === undefined ? TIMING.actionMs : this.state.turnSeconds * 1_000;
    const base = now + (player.sitOutSince === null ? actionMs : 1_000);
    const bank = player.sitOutSince === null ? player.timebankMs : 0;
    this.state.turn = { seat, startedAt: now, baseDeadline: base, deadline: base + bank };
  }

  private report(roster: RoomState["roster"] = this.state.roster): HandReport {
    const hand = this.state.hand!;
    const result = hand.result;
    const players: HandReport["players"] = [];
    for (const entry of roster) {
      if (entry.userId === null) continue;
      const hp = hand.players.find((p) => p.id === entry.id)!;
      const potWon = result!.pots.reduce(
        (sum, pot) => sum + pot.winners.filter((w) => w.seat === hp.seat).reduce((a, w) => a + w.amount, 0),
        0,
      );
      const shown = result!.reveals.find((r) => r.seat === hp.seat);
      players.push({
        userId: entry.userId,
        seatId: entry.seatId!,
        seat: entry.seat,
        stack: hp.stack,
        net: hp.stack - hp.startStack,
        won: potWon > 0,
        potWon,
        hand: shown ? { score: shown.score, name: shown.name } : null,
      });
    }
    return {
      key: `${this.state.id}:${hand.handNo}`,
      tableId: this.state.id,
      mode: this.state.mode,
      level: this.state.level,
      endedAt: this.now,
      players,
      play: { ms: players.length * this.playedMs(), turns: this.state.handTurns ?? 0 },
      history: {
        blinds: { sb: hand.sb, bb: hand.bb },
        button: hand.button,
        seats: hand.players.map((p) => ({
          seat: p.seat,
          name: this.state.roster.find((r) => r.id === p.id)!.name,
          stack: p.startStack,
        })),
        events: this.state.history.slice(),
      },
    };
  }

  /** 이번 핸드에서 한 사람이 플레이한 시간 */
  private playedMs(): number {
    return this.now - (this.state.countFrom ?? this.now);
  }

  private pushReport(report: HandReport): void {
    this.state.outbox.push({ type: "report", report, requests: this.takeRequestEstimate() });
  }

  /** WebSocket 수신 메시지는 20개가 요청 1개로, 알람은 1개씩 계산된다 */
  private takeRequestEstimate(): number {
    const { messages, alarms } = this.state.usage;
    this.state.usage = { messages: 0, alarms: 0 };
    return alarms + Math.ceil(messages / 20);
  }

  /** 핸드가 끝나기 전에 칩을 정산하고 나가는 경우: 잃은 칩을 지금 기록한다 */
  private recordAbandoned(player: RoomPlayer): void {
    const hp = this.inHand(player)!;
    const base = this.report([]);
    this.pushReport({
      ...base,
      key: `${base.key}:${player.userId}`,
      play: { ms: this.playedMs(), turns: this.state.handTurns ?? 0 },
      players: [
        {
          userId: player.userId!,
          seatId: player.seatId!,
          seat: player.seat,
          stack: player.stack,
          net: player.stack - hp.startStack,
          won: false,
          potWon: 0,
          hand: null,
        },
      ],
    });
    this.state.handTurns = 0;
    // 핸드 종료 때 다시 기록되지 않게 명단에서 뺀다 (이름은 history에 이미 담겼다)
    const entry = this.state.roster.find((r) => r.id === player.id)!;
    entry.userId = null;
  }

  private endHand(): void {
    const hand = this.state.hand!;
    this.state.turn = null;
    this.state.botActAt = null;
    for (const player of this.state.players) {
      const hp = this.inHand(player);
      if (hp) player.stack = hp.stack;
    }
    this.pushReport(this.report());
    this.state.handTurns = 0;
    this.state.lastHandEndAt = this.now;
    observeHand(this.state.memory, hand.players, this.state.history);

    for (const player of this.state.players.slice()) {
      if (this.state.closed) return;
      if (player.leaving) this.remove(player, player.leaving);
      else if (player.stack === 0 && player.bot !== null) {
        this.remove(player, "busted");
        // AI 대전은 상대 수를 유지한다
        if (this.state.mode === "ai") this.addBots(1, player.bot);
      }
    }
    if (this.state.closed) return;
    if (this.state.closing) return this.finish(this.state.closing);

    this.keepSeatForHuman();

    const showdown = hand.result!.reveals.length > 0;
    const delay = showdown ? TIMING.showdownDelayMs : TIMING.nextHandDelayMs;
    if (this.humans().some((p) => p.stack === 0)) this.state.bustAt = this.now + delay;
    this.state.nextHandAt = null;
    this.scheduleNextHand(delay);
  }

  private remove(player: RoomPlayer, reason: CloseReason): void {
    const index = this.state.players.indexOf(player);
    if (index < 0) return;
    this.state.players.splice(index, 1);
    this.out.changed = true;
    if (player.userId !== null) {
      this.state.outbox.push({ type: "cashout", seatId: player.seatId!, chips: player.stack });
      if (!player.leaving) this.out.kicked.push({ userId: player.userId, reason });
      if (this.state.mode === "ai" || this.humans().length === 0) {
        // 남은 사람이 없으면 테이블 정리. 진행 중인 핸드는 봇만 남은 것이므로 버린다.
        this.finish(reason);
        return;
      }
      // 방장이 나가면 먼저 들어온 사람이 이어받는다
      if (player.userId === this.state.hostUserId) {
        this.state.hostUserId = (this.humans().find((p) => !p.leaving) ?? this.humans()[0]!).userId;
      }
    }
    this.afterSeatChange();
  }

  private finish(reason: CloseReason): void {
    if (this.state.closed) return;
    this.state.closed = true;
    this.state.hand = null;
    this.state.turn = null;
    this.state.botActAt = null;
    this.state.nextHandAt = null;
    this.state.bustAt = null;
    for (const p of this.humans()) {
      this.state.outbox.push({ type: "cashout", seatId: p.seatId!, chips: p.stack });
      if (!p.leaving) this.out.kicked.push({ userId: p.userId!, reason });
    }
    this.state.players = [];
    for (const w of (this.state.watchers ?? []).slice()) this.removeWatcher(w.userId, reason);
    this.state.outbox.push({ type: "closed", requests: this.takeRequestEstimate() });
    this.out.changed = true;
  }

  // ───────── 화면용 데이터 ─────────

  /** userId에게 보여도 되는 정보만 담는다 */
  viewFor(userId: number): TableView | null {
    const me = this.playerByUser(userId);
    return me ? this.buildView(me) : null;
  }

  /** 관전자용: 모두의 패를 담는다. 남은 덱은 담지 않는다. 허가받은 관전자가 아니면 null */
  watchViewFor(userId: number): TableView | null {
    return this.isWatcher(userId) ? this.buildView(null) : null;
  }

  /** me가 null이면 관전자 */
  private buildView(me: RoomPlayer | null): TableView {
    const { state } = this;
    const hand = state.hand;
    const result = hand?.result ?? null;

    const seats: SeatView[] = state.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((p) => {
        const hp = this.inHand(p);
        const shown = result?.reveals.find((r) => r.seat === hp?.seat);
        const cards = hp ? (me === null || p === me ? hp.hole : shown ? shown.cards : null) : null;
        let status: SeatView["status"] = "waiting";
        if (hp) status = hp.folded ? "folded" : hp.allIn && this.handRunning ? "allin" : "playing";
        if (p.sitOutSince !== null && !(hp && this.handRunning && !hp.folded)) status = "sitout";
        return {
          seat: p.seat,
          name: p.name,
          isBot: p.bot !== null,
          stack: hp && this.handRunning ? hp.stack : p.stack,
          bet: hp && this.handRunning ? hp.bet : 0,
          status,
          connected: p.connected,
          lastAction: hp ? (state.lastActions[p.seat] ?? null) : null,
          hasCards: !!hp && !hp.folded,
          cards: cards ? cards.slice() : null,
        };
      });

    const myTurn = !!me && this.handRunning && hand!.toAct === me.seat && !!this.inHand(me);
    let resultView: ResultView | null = null;
    if (result) {
      const totals = new Map<number, number>();
      for (const pot of result.pots) {
        for (const w of pot.winners) totals.set(w.seat, (totals.get(w.seat) ?? 0) + w.amount);
      }
      resultView = {
        winners: [...totals].map(([seat, amount]) => ({ seat, amount })),
        hands: result.reveals.map((r) => ({ seat: r.seat, name: r.name, best: r.best })),
        pots: result.pots.map((p) => ({ amount: p.amount, winners: p.winners })),
      };
    }

    const host = !!me && me.userId === state.hostUserId;
    const room: TableView["room"] =
      state.title === undefined
        ? null
        : {
            title: state.title,
            locked: !!state.locked,
            waiting: !!state.waiting,
            hostSeat: state.players.find((p) => p.userId === state.hostUserId)?.seat ?? null,
            turnSeconds: state.turnSeconds ?? TIMING.actionMs / 1000,
            spectators: this.spectatorCount(),
            canStart: host && this.canStartRoom(),
            canAddBot: host && this.canAddBot(),
            canRemoveBot: host && this.canRemoveBot(),
          };

    return {
      tableId: state.id,
      mode: state.mode,
      level: state.level,
      handNo: state.handNo,
      street: hand ? hand.street : "waiting",
      board: hand ? hand.board.slice() : [],
      pots: hand && this.handRunning ? computePots(hand.players) : [],
      potTotal: hand && this.handRunning ? hand.players.reduce((sum, p) => sum + p.committed, 0) : 0,
      button: hand ? hand.button : null,
      seats,
      you: me && {
        seat: me.seat,
        sittingOut: me.sitOutSince !== null,
        timebankMs: me.timebankMs,
        banked: me.banked ?? 0,
        legal: myTurn ? legalActions(hand!) : null,
      },
      actionSeq: hand?.actionSeq ?? 0,
      turn: state.turn,
      result: resultView,
      nextHandAt: state.nextHandAt,
      room,
      serverNow: this.now,
    };
  }
}
