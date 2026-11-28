/**
 * 원카드·블랙잭 방의 Durable Object 공통 부분. 규칙은 방 객체(GameRoom)에 맡기고
 * 여기서는 저장, 전송, 알람, Lobby 통지만 한다. (홀덤의 table.ts와 같은 방식)
 */
import { DurableObject } from "cloudflare:workers";
import type { CloseReason } from "../shared/protocol.ts";
import { MIN_CLIENT_VERSION } from "../shared/rules.ts";
import type { Lobby } from "./lobby.ts";

export interface GameOutput {
  changed: boolean;
  kicked: { userId: number; reason: CloseReason }[];
}

/** 저장할 수 있는 상태에 공통으로 있어야 하는 값 */
export interface GameState {
  id: string;
  closed: boolean;
  /** Lobby에 알릴 것 */
  outbox: unknown[];
}

export interface GameRoom<State extends GameState> {
  state: State;
  takeOutput(): GameOutput;
  canConnect(userId: number): boolean;
  connect(userId: number): void;
  disconnect(userId: number): void;
  leave(userId: number, reason?: CloseReason): void;
  close(reason: CloseReason): void;
  /** 연결로 받은 메시지. 보여줄 오류가 있으면 돌려준다 */
  handle(userId: number, message: Record<string, unknown>): string | null;
  tick(): void;
  nextWakeAt(): number | null;
  viewFor(userId: number): unknown;
}

const OUTBOX_RETRY_MS = 5_000;

export abstract class GameTable<State extends GameState> extends DurableObject<Env> {
  protected room: GameRoom<State> | null = null;
  private flushing = false;
  private retryAt: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<State>("room");
      if (saved) this.room = this.restore(saved);
    });
  }

  protected abstract restore(state: State): GameRoom<State>;

  /** Lobby에 하나를 알린다. 같은 내용이 두 번 가도 안전해야 한다 */
  protected abstract deliver(lobby: DurableObjectStub<Lobby>, tableId: string, message: State["outbox"][number]): Promise<void>;

  // ───────── Lobby가 부르는 RPC ─────────

  /** 방이 없으면 false */
  async kick(userId: number): Promise<boolean> {
    if (!this.room) return false;
    this.room.leave(userId, "banned");
    await this.commit();
    return true;
  }

  /** 방이 없으면 false */
  async close(reason: CloseReason): Promise<boolean> {
    if (!this.room) return false;
    this.room.close(reason);
    await this.commit();
    return true;
  }

  // ───────── WebSocket ─────────

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    // 이 헤더는 Worker가 세션을 확인한 뒤 직접 넣는다
    const userId = Number(request.headers.get("x-user-id"));
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    if (!this.room?.canConnect(userId)) {
      server.accept();
      this.shut(server, "not-seated");
      return new Response(null, { status: 101, webSocket: client });
    }
    // 한 사람은 한 연결만. 이전 탭은 끊는다.
    const tag = `u:${userId}`;
    for (const old of this.ctx.getWebSockets(tag)) old.close(4001, "replaced");
    this.ctx.acceptWebSocket(server, [tag]);
    server.serializeAttachment({ userId });
    this.room.connect(userId);
    await this.commit();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (!this.room || typeof raw !== "string" || raw.length > 200) return;
    const { userId } = ws.deserializeAttachment() as { userId: number };
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const error = this.room.handle(userId, message as Record<string, unknown>);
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
    if (!this.room) return;
    const { userId } = ws.deserializeAttachment() as { userId: number };
    const stillOpen = this.ctx.getWebSockets(`u:${userId}`).some((o) => o !== ws && o.readyState === WebSocket.OPEN);
    if (stillOpen) return;
    this.room.disconnect(userId);
    await this.commit();
  }

  async alarm(): Promise<void> {
    if (!this.room) return;
    this.retryAt = null;
    this.room.tick();
    await this.commit();
  }

  // ───────── 저장·전송 ─────────

  private async save(): Promise<void> {
    if (this.room) await this.ctx.storage.put("room", this.room.state);
  }

  protected async commit(): Promise<void> {
    const room = this.room;
    if (!room) return;
    const output = room.takeOutput();
    if (output.changed) await this.save();
    this.broadcast(room, output);
    await this.schedule();
    if (room.state.outbox.length) this.ctx.waitUntil(this.flush());
  }

  private send(ws: WebSocket, message: unknown): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // 닫히는 중인 소켓
    }
  }

  private shut(ws: WebSocket, reason: CloseReason): void {
    this.send(ws, { t: "closed", reason });
    ws.close(1000, reason);
  }

  private broadcast(room: GameRoom<State>, output: GameOutput): void {
    for (const { userId, reason } of output.kicked) {
      for (const ws of this.ctx.getWebSockets(`u:${userId}`)) this.shut(ws, reason);
    }
    if (!output.changed) return;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const { userId } = ws.deserializeAttachment() as { userId: number };
      // 사람마다 보이는 정보가 달라 각자의 화면 데이터를 만든다
      const view = room.viewFor(userId);
      if (view) this.send(ws, { t: "state", view, minClientVersion: MIN_CLIENT_VERSION });
      // 결과를 보낸 뒤 연결을 닫는다
      if (room.state.closed) this.shut(ws, "closed");
    }
  }

  private async schedule(): Promise<void> {
    if (!this.room) return;
    // 닫힌 방은 게임 타이머가 없다. 통지 전에 재시작돼도 다시 깨어나도록 알람을 남긴다
    const backstop = this.room.state.closed && this.room.state.outbox.length ? Date.now() + OUTBOX_RETRY_MS : null;
    const times = [this.room.nextWakeAt(), this.retryAt, backstop].filter(
      (t): t is number => t !== null && t < Number.MAX_SAFE_INTEGER,
    );
    const current = await this.ctx.storage.getAlarm();
    if (!times.length) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const next = Math.max(Math.min(...times), Date.now() + 20);
    if (current !== next) await this.ctx.storage.setAlarm(next);
  }

  /** Lobby에 알릴 것을 순서대로 보낸다 */
  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName("lobby"));
      while (this.room?.state.outbox.length) {
        await this.deliver(lobby, this.room.state.id, this.room.state.outbox[0]);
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
