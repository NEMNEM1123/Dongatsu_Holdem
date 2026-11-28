import { AUTH } from "../shared/rules.ts";
import type { AuthUser, Result } from "./lobby.ts";

export { BlackjackTable } from "./blackjack-table.ts";
export { Lobby } from "./lobby.ts";
export { OneCardTable } from "./onecard-table.ts";
export { Table } from "./table.ts";

const COOKIE = "session";

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const errorJson = (status: number, error: string) => json({ error }, status);

function readCookie(request: Request): string | null {
  const match = /(?:^|;\s*)session=([0-9a-f]{64})(?:;|$)/.exec(request.headers.get("cookie") ?? "");
  return match ? match[1]! : null;
}

function sessionCookie(request: Request, token: string, maxAgeSeconds: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

/** 다른 사이트에서 보낸 요청(CSRF, WebSocket 가로채기)을 막는다 */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 4_096) return {};
  try {
    const body: unknown = JSON.parse(text || "{}");
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const lobbyStub = (env: Env) => env.LOBBY.get(env.LOBBY.idFromName("lobby"));

function respond<T>(result: Result<T>, headers?: (value: T) => Record<string, string>): Response {
  if (!result.ok) return errorJson(result.status, result.error);
  return json({ ok: true }, 200, headers?.(result.value));
}

const valueOf = <T>(result: Result<T>): Response =>
  result.ok ? json(result.value) : errorJson(result.status, result.error);

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const lobby = lobbyStub(env);
  const route = `${request.method} ${url.pathname}`;
  if (request.method !== "GET" && !sameOrigin(request)) return errorJson(403, "잘못된 요청 출처입니다");

  const token = readCookie(request);
  const withSession = (result: { token: string }) => ({
    "set-cookie": sessionCookie(request, result.token, AUTH.sessionMs / 1000),
  });

  if (route === "POST /api/register" || route === "POST /api/login") {
    const { nickname, password } = await readBody(request);
    const result =
      route === "POST /api/register" ? await lobby.register(nickname, password) : await lobby.login(nickname, password);
    return respond(result, withSession);
  }
  if (route === "POST /api/logout") {
    if (token) await lobby.logout(token);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie(request, "", 0) });
  }

  const user: AuthUser | null = token ? await lobby.authenticate(token) : null;
  if (!user) return errorJson(401, "로그인이 필요합니다");

  if (route === "GET /api/me") return json(await lobby.me(user.id));
  if (route === "POST /api/table/ai") return valueOf(await lobby.startAi(user.id, await readBody(request)));
  if (route === "GET /api/feedback") return json(await lobby.myFeedback(user.id));
  if (route === "POST /api/feedback") {
    const { category, body } = await readBody(request);
    return valueOf(await lobby.sendFeedback(user.id, category, body));
  }
  if (route === "GET /api/rooms") return json(await lobby.rooms());
  if (route === "POST /api/rooms") return valueOf(await lobby.createRoom(user.id, await readBody(request)));
  if (route === "POST /api/rooms/join") return valueOf(await lobby.joinRoom(user.id, await readBody(request)));
  if (route === "POST /api/rooms/watch") return valueOf(await lobby.watchRoom(user.id, await readBody(request)));
  if (route === "POST /api/job/start") return valueOf(await lobby.startJob(user.id));
  if (route === "POST /api/job/finish") return valueOf(await lobby.finishJob(user.id));
  if (route === "GET /api/onecard/rooms") return json(await lobby.oneCardRooms());
  if (route === "POST /api/onecard/ai") return valueOf(await lobby.startOneCardAi(user.id, await readBody(request)));
  if (route === "POST /api/onecard/rooms") return valueOf(await lobby.createOneCardRoom(user.id, await readBody(request)));
  if (route === "POST /api/onecard/rooms/join") return valueOf(await lobby.joinOneCardRoom(user.id, await readBody(request)));
  if (route === "GET /api/blackjack/rooms") return json(await lobby.blackjackRooms());
  if (route === "POST /api/blackjack/table/ai") return valueOf(await lobby.startBlackjackAi(user.id, await readBody(request)));
  if (route === "POST /api/blackjack/rooms") return valueOf(await lobby.createBlackjackRoom(user.id, await readBody(request)));
  if (route === "POST /api/blackjack/rooms/join") return valueOf(await lobby.joinBlackjackRoom(user.id, await readBody(request)));
  if (route === "GET /api/blackjack") return json(await lobby.blackjack(user.id));
  if (route === "POST /api/blackjack/start") {
    const { bet } = await readBody(request);
    return valueOf(await lobby.startBlackjack(user.id, bet));
  }
  if (route === "POST /api/blackjack/act") {
    const { id, version, move } = await readBody(request);
    return valueOf(await lobby.actBlackjack(user.id, id, version, move));
  }
  if (route === "POST /api/daily") return valueOf(await lobby.claimDaily(user.id));
  if (route === "GET /api/stats") return json(await lobby.playStats());
  if (route === "GET /api/leaderboard") return json(await lobby.leaderboard());
  if (route === "GET /api/records") return json(await lobby.myRecords(user.id));
  if (route === "GET /api/hand") {
    const hand = await lobby.handDetail(user.id, url.searchParams.get("key") ?? "");
    return hand ? json(hand) : errorJson(404, "기록이 없습니다");
  }
  if (route === "POST /api/admin/claim") {
    const { key } = await readBody(request);
    return valueOf(await lobby.claimAdmin(user.id, key));
  }

  if (url.pathname.startsWith("/api/admin/")) {
    if (!user.isAdmin) return errorJson(403, "관리자만 가능합니다");
    if (route === "GET /api/admin/overview") return json(await lobby.adminOverview());
    if (route === "GET /api/admin/users") return json(await lobby.adminUsers(url.searchParams.get("q") ?? ""));
    if (route === "GET /api/admin/system") return json(await lobby.adminSystem());
    if (route === "GET /api/admin/feedback") return json(await lobby.adminFeedback(url.searchParams.get("done") === "1"));
    if (request.method === "POST") {
      const body = await readBody(request);
      if (url.pathname === "/api/admin/chips") return valueOf(await lobby.adminAdjustChips(body.nickname, body.delta));
      if (url.pathname === "/api/admin/close") return valueOf(await lobby.adminCloseTable(body.tableId));
      if (url.pathname === "/api/admin/feedback/update") return valueOf(await lobby.adminUpdateFeedback(body.id, body.reply, body.done));
      if (url.pathname === "/api/admin/feedback/delete") return valueOf(await lobby.adminDeleteFeedback(body.id));
      if (url.pathname === "/api/admin/ban") return valueOf(await lobby.adminBan(user.id, body.userId, body.reason));
      if (url.pathname === "/api/admin/unban") return valueOf(await lobby.adminUnban(body.userId));
      if (url.pathname === "/api/admin/delete") return valueOf(await lobby.adminDeleteUser(user.id, body.userId, body.confirm));
      if (url.pathname === "/api/admin/maintenance") return valueOf(await lobby.adminSetMaintenance(body.on));
    }
  }

  return errorJson(404, "없는 API입니다");
}

/** 세션을 확인한 뒤 Durable Object로 WebSocket을 넘긴다 */
async function handleSocket(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.headers.get("upgrade") !== "websocket") return errorJson(426, "websocket만 가능합니다");
  if (!sameOrigin(request)) return errorJson(403, "잘못된 요청 출처입니다");
  const token = readCookie(request);
  const user = token ? await lobbyStub(env).authenticate(token) : null;
  if (!user) return errorJson(401, "로그인이 필요합니다");

  const forwarded = new Request(request);
  // 클라이언트가 보낸 값이 있어도 덮어쓴다
  forwarded.headers.set("x-user-id", String(user.id));
  const table = /^\/ws\/table\/([0-9a-f]{24})$/.exec(url.pathname);
  if (table) return env.TABLE.get(env.TABLE.idFromName(table[1]!)).fetch(forwarded);
  const oneCard = /^\/ws\/onecard\/([0-9a-f]{24})$/.exec(url.pathname);
  if (oneCard) return env.ONECARD.get(env.ONECARD.idFromName(oneCard[1]!)).fetch(forwarded);
  const blackjack = /^\/ws\/blackjack\/([0-9a-f]{24})$/.exec(url.pathname);
  if (blackjack) return env.BLACKJACK.get(env.BLACKJACK.idFromName(blackjack[1]!)).fetch(forwarded);
  return errorJson(404, "없는 주소입니다");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (error) {
        console.error(error);
        return errorJson(500, "서버 오류가 발생했습니다");
      }
    }
    if (url.pathname.startsWith("/ws/")) return handleSocket(request, env, url);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
