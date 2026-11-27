/**
 * 테이블 하나의 Durable Object. 규칙은 room.ts(와 engine.ts)에 맡기고
 * 여기서는 저장, 전송, 알람, Lobby 통지만 한다.
 * WebSocket은 Hibernation API를 쓰므로 메모리 상태는 언제든 저장본에서 복구된다.
 */
import { DurableObject } from "cloudflare:workers";
import { secureRandomInt } from "../shared/cards.ts";
import type { CloseReason, ClientMessage, Difficulty, ServerMessage, TableMode } from "../shared/protocol.ts";
import { MIN_CLIENT_VERSION } from "../shared/rules.ts";
import { Room, createRoomState, type Output, type Outbox, type RoomOptions, type RoomState } from "./room.ts";

export interface SeatRequest {
  userId: number;
  seatId: string;
  name: string;
  chips: number;
}

export interface CreateTable {
  id: string;
  mode: TableMode;
  level: number;
  difficulty: Difficulty;
  humans: SeatRequest[];
  bots: number;
  room?: RoomOptions;
}

const deps = { now: () => Date.now(), randomInt: secureRandomInt };
const OUTBOX_RETRY_MS = 5_000;

type Attachment = { userId: number };

export class Table extends DurableObject<Env> {
  private room: Room | null = null;
  private flushing = false;
  private retryAt: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<RoomState>("room");
      if (saved) this.room = new Room(saved, deps);
    });
  }

  // ───────── Lobby가 부르는 RPC ─────────

  async create(options: CreateTable): Promise<boolean> {
    if (this.room) return false;
    const room = new Room(createRoomState(options), deps);
    for (const human of options.humans) room.addHuman(human);
    room.addBots(options.bots, options.difficulty);
    this.room = room;
    await this.commit();
    return true;
  }

  async seat(request: SeatRequest): Promise<boolean> {
    if (!this.room || !this.room.addHuman(request)) return false;
    await this.commit();
    return true;
  }

  async close(reason: CloseReason, immediate: boolean): Promise<boolean> {
    if (!this.room) return false;
    this.room.close(reason, immediate);
    await this.commit();
    return true;
  }

  /** 테이블이 없으면 false */
  async kick(userId: number): Promise<boolean> {
    if (!this.room) return false;
    this.room.kick(userId);
    await this.commit();
    return true;
  }

  async summary(): Promise<{ players: string[]; handNo: number } | null> {
    if (!this.room) return null;
    return { players: this.room.state.players.map((p) => p.name), handNo: this.room.state.handNo };
  }

  // ───────── WebSocket ─────────

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    // 이 헤더는 Worker가 세션을 확인한 뒤 직접 넣는다
    const userId = Number(request.headers.get("x-user-id"));
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    const tag = `u:${userId}`;

    if (!this.room || !this.room.playerByUser(userId) || this.room.playerByUser(userId)!.leaving) {
      server.accept();
      this.send(server, { t: "closed", reason: "not-seated" });
      server.close(1000, "not-seated");
      return new Response(null, { status: 101, webSocket: client });
    }

    // 한 사람은 한 연결만. 이전 탭은 끊는다.
    for (const old of this.ctx.getWebSockets(tag)) old.close(4001, "replaced");
    this.ctx.acceptWebSocket(server, [tag]);
    server.serializeAttachment({ userId } satisfies Attachment);
    this.room.connect(userId);
    await this.commit();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const room = this.room;
    if (!room || typeof raw !== "string" || raw.length > 500) return;
    const { userId } = ws.deserializeAttachment() as Attachment;
    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }
    room.state.usage.messages++;
    let error: string | null = null;
    switch (message?.t) {
      case "action":
        error = room.action(userId, message.handNo, message.seq, message.action);
        break;
      case "leave":
        room.leave(userId);
        break;
      case "sitin":
        room.sitIn(userId);
        break;
      case "start":
        error = room.start(userId);
        break;
      case "addbot":
        error = room.addBot(userId);
        break;
      case "removebot":
        error = room.removeBot(userId);
        break;
      case "emote":
        room.emote(userId, message.id);
        break;
      default:
        return;
    }
    if (error) this.send(ws, { t: "error", message: error });
    await this.commit();
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "bye");
    } catch {
      // 이미 닫힌 소켓
    }
    await this.dropped(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.dropped(ws);
  }

  private async dropped(ws: WebSocket): Promise<void> {
    const room = this.room;
    if (!room) return;
    const { userId } = ws.deserializeAttachment() as Attachment;
    const stillOpen = this.ctx
      .getWebSockets(`u:${userId}`)
      .some((other) => other !== ws && other.readyState === WebSocket.OPEN);
    if (stillOpen) return;
    room.disconnect(userId);
    await this.commit();
  }

  async alarm(): Promise<void> {
    if (!this.room) return;
    this.retryAt = null;
    this.room.state.usage.alarms++;
    this.room.tick();
    await this.commit();
  }

  // ───────── 저장·전송 ─────────

  private async save(): Promise<void> {
    if (this.room) await this.ctx.storage.put("room", this.room.state);
  }

  private async commit(): Promise<void> {
    const room = this.room;
    if (!room) return;
    const output = room.takeOutput();
    if (output.changed) await this.save();
    this.broadcast(output);
    await this.schedule();
    if (room.state.outbox.length) this.ctx.waitUntil(this.flush());
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // 닫히는 중인 소켓
    }
  }

  private broadcast(output: Output): void {
    const room = this.room!;
    for (const { userId, reason } of output.kicked) {
      for (const ws of this.ctx.getWebSockets(`u:${userId}`)) {
        this.send(ws, { t: "closed", reason });
        ws.close(1000, reason);
      }
    }
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const { userId } = ws.deserializeAttachment() as Attachment;
      if (output.changed) {
        // 사람마다 보이는 정보가 달라 각자의 화면 데이터를 만든다
        const view = room.viewFor(userId);
        if (view) this.send(ws, { t: "state", view, events: output.events, minClientVersion: MIN_CLIENT_VERSION });
      }
      for (const emote of output.emotes) this.send(ws, { t: "emote", ...emote });
    }
  }

  private async schedule(): Promise<void> {
    if (!this.room) return;
    // 닫힌 테이블은 게임 타이머가 없다. 칩 반환을 알리기 전에 재시작돼도 다시 깨어나도록 알람을 남긴다.
    const backstop = this.room.state.closed && this.room.state.outbox.length ? Date.now() + OUTBOX_RETRY_MS : null;
    const times = [this.room.nextWakeAt(), this.retryAt, backstop].filter((t): t is number => t !== null);
    const current = await this.ctx.storage.getAlarm();
    if (!times.length) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const next = Math.max(Math.min(...times), Date.now() + 20);
    if (current !== next) await this.ctx.storage.setAlarm(next);
  }

  private async deliver(message: Outbox): Promise<void> {
    const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName("lobby"));
    const tableId = this.room!.state.id;
    if (message.type === "cashout") await lobby.cashOut(message.seatId, message.chips);
    else if (message.type === "report") await lobby.reportHand(message.report, message.requests);
    else if (message.type === "room") await lobby.roomUpdated(tableId, message.host, message.started, message.bots);
    else await lobby.tableClosed(tableId, message.requests);
  }

  /** Lobby에 알릴 것을 순서대로 보낸다. Lobby 쪽은 같은 내용을 두 번 받아도 안전하다. */
  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.room?.state.outbox.length) {
        await this.deliver(this.room.state.outbox[0]!);
        this.room.state.outbox.shift();
        await this.save();
      }
      if (this.room?.state.closed) {
        this.room = null;
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
      }
    } catch (error) {
      console.error("lobby 통지 실패, 다시 시도합니다", error);
      this.retryAt = Date.now() + OUTBOX_RETRY_MS;
      await this.schedule();
    } finally {
      this.flushing = false;
    }
  }
}
