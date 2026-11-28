/**
 * 로비. 첫 화면은 게임 고르기, 그다음은 방식 고르기, 그다음은 그 일 하나만 하는 화면이다.
 *   #/                       게임 고르기
 *   #/game/<게임>            방식 고르기
 *   #/game/<게임>/<화면>     AI 설정, 방 목록, 방 만들기 등
 */
import type { Difficulty, MeInfo } from "../../shared/protocol.ts";
import { BLIND_LEVELS, BOT, CHIPS, JOB, buyinRange } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { checkVersion, go, type View } from "../app.ts";
import { chips, h, toast } from "../dom.ts";
import { oneCardRules } from "../onecard-ui.ts";
import { openSettings } from "../settings.ts";
import { createBlackjackLobby } from "./blackjack-lobby.ts";
import { createJobPanel } from "./job.ts";
import { createOneCardPanel } from "./onecard-lobby.ts";
import { createRoomPanel } from "./rooms.ts";

const PREFS_KEY = "lobbyPrefs";

interface Prefs {
  level: number;
  bots: number;
  difficulty: Difficulty;
}

const loadPrefs = (): Prefs => {
  const defaults: Prefs = { level: 0, bots: 3, difficulty: "normal" };
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>) };
  } catch {
    return defaults;
  }
};

/** 바이인 슬라이더. 잔고가 모자라면 안내만 보여주고 value는 null */
export function buyinField(level: number, balance: number, current: number, onChange: (value: number) => void) {
  const range = buyinRange(level);
  if (balance < range.min) {
    const element = h("p", { class: "muted", text: `이 단계는 잔고가 ${chips(range.min)} 이상이어야 합니다.` });
    return { element, value: null };
  }
  const max = Math.min(range.max, balance);
  const value = current >= range.min && current <= max ? current : max;
  const label = h("strong", { class: "num", text: chips(value) });
  const step = BLIND_LEVELS[level]!.bb;
  const element = h(
    "label",
    { class: "field" },
    h("span", { class: "label" }, "바이인 ", label),
    h("small", { class: "muted", text: "매 판 이 금액까지만 들고 갑니다. 넘게 딴 칩은 다음 판이 시작될 때 잔고로 들어갑니다." }),
    h("input", {
      type: "range",
      min: String(range.min),
      max: String(max),
      step: String(step),
      value: String(value),
      disabled: max === range.min,
      oninput: (e: Event) => {
        // 단계 간격 때문에 끝값에 못 닿는 경우를 보정
        const v = Number((e.target as HTMLInputElement).value);
        const picked = max - v < step ? max : v;
        label.textContent = chips(picked);
        onChange(picked);
      },
    }),
  );
  return { element, value };
}

export function segmented<T extends string | number>(
  label: string,
  options: { value: T; text: string; hint?: string }[],
  current: T,
  onPick: (value: T) => void,
): HTMLElement {
  return h(
    "div",
    { class: "field" },
    h("span", { class: "label", text: label }),
    h(
      "div",
      { class: "segmented", role: "group", "aria-label": label },
      options.map((o) =>
        h(
          "button",
          {
            type: "button",
            class: o.value === current ? "selected" : "",
            "aria-pressed": String(o.value === current),
            onclick: () => onPick(o.value),
          },
          o.text,
          o.hint ? h("small", { text: o.hint }) : null,
        ),
      ),
    ),
  );
}

export const blindText = (level: number): string => {
  const { sb, bb } = BLIND_LEVELS[level]!;
  return `${sb}/${bb}`;
};

// ───────── 메뉴 구성 ─────────

type Game = "holdem" | "blackjack" | "onecard" | "job";

const GAMES: { id: Game; name: string; text: string }[] = [
  { id: "holdem", name: "텍사스 홀덤", text: "AI와 또는 친구와" },
  { id: "blackjack", name: "블랙잭", text: "딜러를 이겨라" },
  { id: "onecard", name: "원카드", text: "먼저 다 내면 승리" },
  { id: "job", name: "청소 알바", text: `1번에 ${chips(JOB.reward)}칩` },
];

interface Choice {
  screen: string;
  icon: "ai" | "list" | "create" | "solo" | "learn";
  name: string;
  text: string;
  /** 게임이 아닌 설명 화면. 작게 보여준다 */
  minor?: boolean;
  /** 기본 경로(#/game/게임/화면)가 아닐 때 */
  path?: string;
}

const ROOMS: Choice[] = [
  { screen: "rooms", icon: "list", name: "방 목록", text: "열린 방에 들어갑니다" },
  { screen: "create", icon: "create", name: "방 만들기", text: "새 방을 열고 친구를 부릅니다" },
];

const CHOICES: Record<Exclude<Game, "job">, Choice[]> = {
  holdem: [
    { screen: "ai", icon: "ai", name: "AI와 대전", text: "혼자서 바로 시작합니다" },
    ...ROOMS,
    { screen: "tutorial", icon: "learn", name: "튜토리얼", text: "홀덤을 처음 배운다면", minor: true, path: "/tutorial" },
  ],
  blackjack: [
    { screen: "solo", icon: "solo", name: "혼자 하기", text: "딜러와 1:1, 한 판씩" },
    { screen: "ai", icon: "ai", name: "AI와 함께", text: "AI와 같은 테이블에 앉습니다" },
    ...ROOMS,
    { screen: "tutorial", icon: "learn", name: "튜토리얼", text: "블랙잭을 처음 배운다면", minor: true, path: "/tutorial/blackjack" },
  ],
  onecard: [
    { screen: "ai", icon: "ai", name: "AI와 대전", text: "혼자서 바로 시작합니다" },
    ...ROOMS,
    { screen: "rules", icon: "learn", name: "게임 규칙", text: "공격, 특수 카드, 원카드 외치기", minor: true },
  ],
};

const isGame = (value: string): value is Game => GAMES.some((g) => g.id === value);

/** 칩이 걸린 게임에 앉아 있으면 돌아갈 곳 */
function resumeTarget(me: MeInfo): { title: string; text: string; path: string } | null {
  if (me.seat) {
    return {
      title: "진행 중인 홀덤 테이블이 있습니다",
      text: `${me.seat.mode === "ai" ? "AI 대전" : "방"} · ${blindText(me.seat.level)}`,
      path: `/table/${me.seat.tableId}`,
    };
  }
  if (me.oneCard) return { title: "참가 중인 원카드가 있습니다", text: "방금 나왔다면 잠시 후 자동으로 정리됩니다.", path: `/onecard/${me.oneCard}` };
  if (me.blackjackTable) {
    return {
      title: "앉아 있는 블랙잭 테이블이 있습니다",
      text: "방금 나왔다면 이번 판이 끝난 뒤 남은 칩이 잔고로 돌아옵니다.",
      path: `/bjtable/${me.blackjackTable}`,
    };
  }
  return null;
}

export const lobbyView: View = async (root, param) => {
  const [gameId = "", screen = ""] = param.split("/");
  const game = isGame(gameId) ? gameId : null;
  // 없는 화면 주소는 한 단계 위로 본다
  const current = game && game !== "job" ? (CHOICES[game].find((c) => c.screen === screen && !c.path) ?? null) : null;

  let me = await api<MeInfo>("me");
  checkVersion(me.minClientVersion);
  let disposed = false;
  const prefs = loadPrefs();
  let buyin = 0;

  const refreshMe = async () => {
    me = await api<MeInfo>("me");
    render();
  };
  const context = { me: () => me, rerender: () => render() };
  const rooms = createRoomPanel(context);
  const oneCard = createOneCardPanel(context);
  const blackjack = createBlackjackLobby({ ...context, changed: refreshMe });
  const job = createJobPanel({ paid: refreshMe });

  const claimDaily = async () => {
    try {
      const { amount } = await api<{ amount: number }>("daily", {});
      toast(`출석 칩 ${chips(amount)}을 받았습니다`);
      await refreshMe();
    } catch (error) {
      toast((error as Error).message);
    }
  };

  const logout = async () => {
    await api("logout", {});
    go("/login");
  };

  const notice = (title: string, text: string, button: string, onClick: () => void) =>
    h(
      "section",
      { class: "panel stack resume" },
      h("h2", { text: title }),
      h("p", { class: "muted", text }),
      h("button", { type: "button", class: "primary big", text: button, onclick: onClick }),
    );

  const resumeBanner = (): HTMLElement | null => {
    const target = resumeTarget(me);
    if (!target) return null;
    // 방금 나온 홀덤 테이블은 정리될 때까지 돌아가기를 권하지 않는다
    if (me.seat && sessionStorage.getItem("leftTable") === me.seat.tableId) {
      return h(
        "section",
        { class: "panel stack resume" },
        h("h2", { text: "나온 테이블을 정리하는 중입니다" }),
        h("p", { class: "muted", text: "콜을 기다리는 베팅이 있어, 이번 핸드가 끝나면 남은 칩이 잔고로 돌아옵니다." }),
      );
    }
    return notice(target.title, target.text, "돌아가기", () => go(target.path));
  };

  // ───────── 첫 화면 ─────────

  const home = (): (HTMLElement | null | false)[] => [
    h(
      "header",
      { class: "topbar home-bar" },
      h("h1", { class: "logo", text: "돈까스 홀덤" }),
      h(
        "nav",
        {},
        h("button", { type: "button", class: "tool", text: "🏆", "aria-label": "순위와 기록", onclick: () => go("/records") }),
        h("button", {
          type: "button",
          class: "tool settings-button",
          text: "⚙",
          "aria-label": "설정과 계정",
          onclick: () => openSettings({ isAdmin: me.isAdmin, onLogout: () => void logout() }),
        }),
      ),
    ),
    h(
      "div",
      { class: "wallet" },
      h("div", {}, h("span", { class: "muted small", text: me.nickname }), h("strong", { class: "num huge", text: chips(me.balance) })),
      me.dailyAvailable && h("button", { type: "button", class: "primary", text: `출석 +${chips(CHIPS.daily)}`, onclick: () => void claimDaily() }),
    ),
    me.maintenance && h("p", { class: "muted small center-text", text: me.isAdmin ? "점검 모드입니다. 관리자만 게임을 시작할 수 있습니다." : "서버 점검 중입니다." }),
    resumeBanner(),
    me.balance < CHIPS.brokeBelow &&
      !resumeTarget(me) &&
      h("p", { class: "callout", text: `칩이 부족합니다. 청소 알바로 ${chips(JOB.reward)}칩을 벌 수 있어요.` }),
    h(
      "nav",
      { class: "game-grid", "aria-label": "게임 선택" },
      GAMES.map((g) =>
        h(
          "button",
          { type: "button", class: "game-card", onclick: () => go(`/game/${g.id}`) },
          h("img", { src: `/art/cover-${g.id}.webp`, alt: "", width: 960, height: 540 }),
          h("span", { class: "game-name", text: g.name }),
          h("small", { text: g.text }),
        ),
      ),
    ),
  ];

  // ───────── 하위 화면 ─────────

  const subHeader = (title: string, back: string) =>
    h(
      "header",
      { class: "topbar sub-bar" },
      h("button", { type: "button", class: "back", text: "←", "aria-label": "뒤로", onclick: () => go(back) }),
      h("h1", { text: title }),
      h("span", { class: "balance-pill num", "aria-label": `보유 칩 ${chips(me.balance)}` }, chips(me.balance)),
    );

  const menu = (id: Exclude<Game, "job">): (HTMLElement | null)[] => [
    h("img", { class: "game-hero", src: `/art/cover-${id}.webp`, alt: "", width: 960, height: 540 }),
    resumeBanner(),
    h(
      "nav",
      { class: "mode-list", "aria-label": "방식 선택" },
      CHOICES[id].map((c) =>
        h(
          "button",
          { type: "button", class: `mode-card ${c.minor ? "minor" : ""}`, onclick: () => go(c.path ?? `/game/${id}/${c.screen}`) },
          h("img", { src: `/art/icon-${c.icon}.webp`, alt: "", width: 192, height: 192 }),
          h("span", {}, h("strong", { text: c.name }), h("small", { text: c.text })),
          h("i", { "aria-hidden": "true", text: "›" }),
        ),
      ),
    ),
  ];

  const holdemAi = (): HTMLElement => {
    const set = <K extends keyof Prefs>(key: K, value: Prefs[K]) => {
      prefs[key] = value;
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
      if (key === "level") buyin = 0;
      render();
    };
    const start = async () => {
      try {
        const { tableId } = await api<{ tableId: string }>("table/ai", {
          level: prefs.level,
          bots: prefs.bots,
          difficulty: prefs.difficulty,
          buyin,
        });
        go(`/table/${tableId}`);
      } catch (error) {
        toast((error as Error).message);
      }
    };
    const field = buyinField(prefs.level, me.balance, buyin, (v) => (buyin = v));
    if (field.value !== null) buyin = field.value;
    return h(
      "section",
      { class: "panel stack" },
      segmented(
        "블라인드",
        BLIND_LEVELS.map((_, i) => ({ value: i, text: blindText(i), hint: `바이인 ${chips(buyinRange(i).min)}~` })),
        prefs.level,
        (v) => set("level", v),
      ),
      segmented(
        "AI 인원",
        Array.from({ length: BOT.maxInAiMode }, (_, i) => ({ value: i + 1, text: `${i + 1}명` })),
        prefs.bots,
        (v) => set("bots", v),
      ),
      segmented<Difficulty>(
        "난이도",
        [{ value: "easy", text: "쉬움" }, { value: "normal", text: "보통" }, { value: "hard", text: "어려움" }],
        prefs.difficulty,
        (v) => set("difficulty", v),
      ),
      field.element,
      h("button", { type: "button", class: "primary big", text: "게임 시작", disabled: field.value === null, onclick: () => void start() }),
    );
  };

  /** 게임을 시작하거나 참가하는 화면. 앉아 있는 곳이 있거나 점검 중이면 안내만 보여준다 */
  const playScreen = (build: () => HTMLElement): HTMLElement => {
    const busy = resumeBanner();
    if (busy) return busy;
    if (me.maintenance && !me.isAdmin) {
      return notice("서버 점검 중입니다", "점검이 끝난 뒤에 새 게임을 시작할 수 있습니다.", "다시 확인", () => void refreshMe());
    }
    return build();
  };

  const content = (): (HTMLElement | null | false)[] => {
    if (!game) return home();
    if (game === "job") return [subHeader("청소 알바", "/"), playScreen(job.render)];
    const name = GAMES.find((g) => g.id === game)!.name;
    if (!current) return [subHeader(name, "/"), ...menu(game)];
    const header = subHeader(`${name} · ${current.name}`, `/game/${game}`);
    if (current.screen === "rules") {
      const rules = oneCardRules();
      rules.open = true;
      return [header, rules];
    }
    const build = (): HTMLElement => {
      if (game === "blackjack") return blackjack.render(current.screen as "solo" | "ai" | "rooms" | "create");
      if (game === "onecard") return oneCard.render(current.screen as "ai" | "rooms" | "create");
      return current.screen === "ai" ? holdemAi() : rooms.render(current.screen as "rooms" | "create");
    };
    return [header, playScreen(build)];
  };

  const render = () => {
    if (disposed) return;
    const list = current?.screen === "rooms";
    root.replaceChildren(h("main", { class: `page lobby ${game ? "" : "home"} ${list ? "fill" : ""}` }, ...content()));
  };

  render();
  window.scrollTo(0, 0);
  if (current?.screen === "rooms") {
    if (game === "holdem") void rooms.refresh();
    if (game === "onecard") void oneCard.refresh();
    if (game === "blackjack") void blackjack.refresh("rooms");
  }
  if (game === "blackjack" && current?.screen === "solo") void blackjack.refresh("solo");

  // 방금 게임에서 나온 경우 칩 반환이 조금 늦을 수 있어 다시 확인한다
  let rechecks = 60;
  let recheckTimer = 0;
  const recheck = () => {
    if (disposed || !resumeTarget(me) || rechecks-- <= 0) return;
    recheckTimer = window.setTimeout(async () => {
      me = await api<MeInfo>("me").catch(() => me);
      render();
      recheck();
    }, 1500);
  };
  recheck();

  return () => {
    disposed = true;
    job.dispose();
    blackjack.dispose();
    clearTimeout(recheckTimer);
  };
};
