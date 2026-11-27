const HEARTBEAT_MS = 25_000;
const SILENCE_LIMIT_MS = 60_000;

export interface Channel {
  send(data: unknown): void;
  close(): void;
}

/** 끊기면 다시 붙는 WebSocket. 서버가 정상 종료(1000)하거나 다른 창이 대체(4001)하면 멈춘다. */
export function openChannel<T>(
  path: string,
  handlers: {
    message: (data: T) => void;
    /** connected=false면 재연결 중 */
    status?: (connected: boolean) => void;
    ended?: (code: number) => void;
  },
): Channel {
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let retryTimer = 0;
  let heartbeat = 0;
  let lastHeard = 0;

  const connect = () => {
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${location.host}${path}`);
    ws = socket;
    lastHeard = Date.now();
    socket.onopen = () => {
      attempt = 0;
      handlers.status?.(true);
    };
    socket.onmessage = (event) => {
      lastHeard = Date.now();
      if (event.data !== "pong") handlers.message(JSON.parse(String(event.data)) as T);
    };
    socket.onclose = (event) => {
      if (socket === ws) dropped(event.code);
    };
  };

  const dropped = (code: number) => {
    ws = null;
    if (stopped) return;
    if (code === 1000 || code === 4001) {
      stop();
      handlers.ended?.(code);
      return;
    }
    handlers.status?.(false);
    clearTimeout(retryTimer);
    retryTimer = window.setTimeout(connect, Math.min(8_000, 500 * 2 ** attempt++));
  };

  const reconnectNow = () => {
    if (stopped) return;
    const old = ws;
    ws = null;
    old?.close();
    handlers.status?.(false);
    clearTimeout(retryTimer);
    connect();
  };

  const onVisible = () => {
    // 휴대폰에서 화면을 다시 켰을 때 바로 복구
    if (document.visibilityState === "visible" && (!ws || ws.readyState > WebSocket.OPEN)) reconnectNow();
  };

  // 다른 페이지로 이동하면 브라우저가 이 페이지를 보관하면서 연결을 살려 둘 수 있다.
  // 서버가 "접속 중"으로 오해하지 않게 직접 닫고, 뒤로 돌아오면 다시 붙는다.
  const onPageHide = () => {
    const old = ws;
    ws = null;
    clearTimeout(retryTimer);
    old?.close(1000);
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) reconnectNow();
  };

  const stop = () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearInterval(heartbeat);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", reconnectNow);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
  };

  heartbeat = window.setInterval(() => {
    if (ws?.readyState !== WebSocket.OPEN) return;
    if (Date.now() - lastHeard > SILENCE_LIMIT_MS) reconnectNow();
    else ws.send("ping"); // 서버가 깨어나지 않고 자동 응답한다
  }, HEARTBEAT_MS);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", reconnectNow);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  connect();

  return {
    send(data) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
    },
    close() {
      stop();
      ws?.close(1000);
      ws = null;
    },
  };
}
