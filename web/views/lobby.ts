import type { Difficulty, Leaderboard, MeInfo, QueueServerMessage, TableMode } from "../../shared/protocol.ts";
import { BLIND_LEVELS, BOT, CHIPS, MATCH, buyinRange } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { checkVersion, go, type View } from "../app.ts";
import { deckToggle } from "../cards.ts";
import { chips, h, toast } from "../dom.ts";
import { openChannel, type Channel } from "../socket.ts";
import { rankList } from "./records.ts";

const PREFS_KEY = "lobbyPrefs";

interface Prefs {
  mode: TableMode;
  level: number;
  bots: number;
  difficulty: Difficulty;
}

const loadPrefs = (): Prefs => {
  const defaults: Prefs = { mode: "ai", level: 0, bots: 3, difficulty: "normal" };
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>) };
  } catch {
    return defaults;
  }
};

function segmented<T extends string | number>(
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

export const lobbyView: View = async (root) => {
  let me = await api<MeInfo>("me");
  checkVersion(me.minClientVersion);
  let board: Leaderboard | null = null;
  let clockOffset = me.serverNow - Date.now();
  const restoreText = h("p", { class: "muted small" });
  let restoring = false;

  const refreshMe = async () => {
    me = await api<MeInfo>("me");
    clockOffset = me.serverNow - Date.now();
    render();
  };

  const paintRestore = () => {
    if (me.restoreAt === null) return;
    const left = Math.ceil((me.restoreAt - Date.now() - clockOffset) / 1000);
    restoreText.textContent =
      left > 0
        ? `칩이 바닥났습니다. ${Math.floor(left / 60)}분 ${left % 60}초 뒤 ${chips(CHIPS.restoreTo)}칩으로 복구됩니다.`
        : "칩을 복구하는 중…";
    if (left <= 0 && !restoring) {
      restoring = true;
      void refreshMe().catch(() => {}).finally(() => (restoring = false));
    }
  };

  const claimDaily = async () => {
    try {
      const { amount } = await api<{ amount: number }>("daily", {});
      toast(`출석 칩 ${chips(amount)}을 받았습니다`);
      await refreshMe();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  const prefs = loadPrefs();
  let buyin = 0;
  let queue: Channel | null = null;
  let queued: { since: number; waiting: number; offset: number } | null = null;
  let timer = 0;
  let disposed = false;

  const stopQueue = () => {
    queue?.close();
    queue = null;
    queued = null;
    clearInterval(timer);
  };

  const startAi = async () => {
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

  const queueStatus = h("p", { role: "status" });
  const fillButton = h("button", {
    text: "AI로 빈자리 채우기",
    hidden: true,
    onclick: () => queue?.send({ t: "fillbots" }),
  });

  const paintQueue = () => {
    if (!queued) {
      queueStatus.textContent = "대기열에 연결하는 중…";
      return;
    }
    const waited = Date.now() + queued.offset - queued.since;
    queueStatus.textContent = `상대를 찾는 중 · ${Math.max(0, Math.floor(waited / 1000))}초 · 같은 단계 대기 ${queued.waiting}명`;
    fillButton.hidden = !(MATCH.aiFillEnabled && waited >= MATCH.aiFillAfterMs);
  };

  const startQueue = () => {
    stopQueue();
    queue = openChannel<QueueServerMessage>(`/ws/queue?level=${prefs.level}&buyin=${buyin}`, {
      message: (m) => {
        if (m.t === "queued") queued = { since: m.since, waiting: m.waiting, offset: m.serverNow - Date.now() };
        else if (m.t === "matched") {
          stopQueue();
          go(`/table/${m.tableId}`);
          return;
        } else {
          toast(m.message);
          if (!queued || queue === null) {
            stopQueue();
            render();
            return;
          }
        }
        paintQueue();
      },
      status: (connected) => {
        if (!connected) queued = null;
        paintQueue();
      },
      ended: () => {
        if (disposed || !queue) return;
        stopQueue();
        render();
      },
    });
    timer = window.setInterval(paintQueue, 500);
    fillButton.hidden = true;
    render();
    paintQueue();
  };

  const playPanel = (): HTMLElement => {
    if (me.seat && sessionStorage.getItem("leftTable") === me.seat.tableId) {
      return h(
        "section",
        { class: "panel stack" },
        h("h2", { text: "나온 테이블을 정리하는 중입니다" }),
        h("p", { class: "muted", text: "콜을 기다리는 베팅이 있어, 이번 핸드가 끝나면 남은 칩이 잔고로 돌아옵니다." }),
      );
    }
    if (me.seat) {
      const seat = me.seat;
      return h(
        "section",
        { class: "panel stack" },
        h("h2", { text: "진행 중인 테이블이 있습니다" }),
        h("p", { class: "muted", text: `${seat.mode === "ai" ? "AI 대전" : "매칭 대전"} · ${blindText(seat.level)}` }),
        h("button", { class: "primary", text: "테이블로 돌아가기", onclick: () => go(`/table/${seat.tableId}`) }),
      );
    }
    if (me.maintenance && !me.isAdmin) {
      return h(
        "section",
        { class: "panel stack" },
        h("h2", { text: "서버 점검 중입니다" }),
        h("p", { class: "muted", text: "점검이 끝난 뒤에 새 게임을 시작할 수 있습니다." }),
        h("button", { text: "다시 확인", onclick: () => void refreshMe() }),
      );
    }
    if (queue) {
      return h(
        "section",
        { class: "panel stack" },
        h("h2", { text: `빠른 매칭 · ${blindText(prefs.level)}` }),
        queueStatus,
        fillButton,
        h("button", { text: "취소", onclick: () => (stopQueue(), render()) }),
      );
    }

    const range = buyinRange(prefs.level);
    const affordable = me.balance >= range.min;
    const max = Math.min(range.max, Math.max(range.min, me.balance));
    if (buyin < range.min || buyin > max) buyin = max;
    const buyinLabel = h("strong", { class: "num", text: chips(buyin) });
    const set = <K extends keyof Prefs>(key: K, value: Prefs[K]) => {
      prefs[key] = value;
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
      if (key === "level") buyin = 0;
      render();
    };

    return h(
      "section",
      { class: "panel stack" },
      segmented<TableMode>(
        "모드",
        [{ value: "ai", text: "AI 대전", hint: "혼자 바로 시작" }, { value: "match", text: "빠른 매칭", hint: "다른 사람과 실시간" }],
        prefs.mode,
        (v) => set("mode", v),
      ),
      segmented(
        "블라인드",
        BLIND_LEVELS.map((_, i) => ({ value: i, text: blindText(i), hint: `바이인 ${chips(buyinRange(i).min)}~` })),
        prefs.level,
        (v) => set("level", v),
      ),
      prefs.mode === "ai" &&
        segmented(
          "AI 인원",
          Array.from({ length: BOT.maxInAiMode }, (_, i) => ({ value: i + 1, text: `${i + 1}명` })),
          prefs.bots,
          (v) => set("bots", v),
        ),
      prefs.mode === "ai" &&
        segmented<Difficulty>(
          "난이도",
          [{ value: "easy", text: "쉬움" }, { value: "normal", text: "보통" }, { value: "hard", text: "어려움" }],
          prefs.difficulty,
          (v) => set("difficulty", v),
        ),
      affordable &&
        h(
          "label",
          { class: "field" },
          h("span", { class: "label" }, "바이인 ", buyinLabel),
          h("input", {
            type: "range",
            min: String(range.min),
            max: String(max),
            step: String(BLIND_LEVELS[prefs.level]!.bb),
            value: String(buyin),
            disabled: max === range.min,
            oninput: (e: Event) => {
              // 단계 간격 때문에 끝값에 못 닿는 경우를 보정
              const v = Number((e.target as HTMLInputElement).value);
              buyin = max - v < BLIND_LEVELS[prefs.level]!.bb ? max : v;
              buyinLabel.textContent = chips(buyin);
            },
          }),
        ),
      !affordable && h("p", { class: "muted", text: `이 단계는 잔고가 ${chips(range.min)} 이상이어야 합니다.` }),
      h("button", {
        class: "primary big",
        text: prefs.mode === "ai" ? "게임 시작" : "매칭 시작",
        disabled: !affordable,
        onclick: () => (prefs.mode === "ai" ? void startAi() : startQueue()),
      }),
    );
  };

  const render = () => {
    if (disposed) return;
    root.replaceChildren(
      h(
        "main",
        { class: "page lobby" },
        h(
          "header",
          { class: "topbar" },
          h("h1", { class: "logo", text: "돈까스 홀덤" }),
          h(
            "nav",
            {},
            me.isAdmin && h("button", { class: "ghost", text: "관리자", onclick: () => go("/admin") }),
            deckToggle(),
            h("button", {
              class: "ghost",
              text: "로그아웃",
              onclick: async () => {
                stopQueue();
                await api("logout", {});
                go("/login");
              },
            }),
          ),
        ),
        h(
          "section",
          { class: "panel balance" },
          h("div", {}, h("span", { class: "muted", text: me.nickname }), h("strong", { class: "num huge", text: chips(me.balance) })),
          h("button", {
            text: me.dailyAvailable ? `출석 +${chips(CHIPS.daily)}` : "출석 완료",
            disabled: !me.dailyAvailable,
            onclick: () => void claimDaily(),
          }),
        ),
        me.restoreAt !== null && restoreText,
        me.maintenance && me.isAdmin && h("p", { class: "muted small", text: "점검 모드입니다. 관리자만 게임을 시작할 수 있습니다." }),
        playPanel(),
        h(
          "section",
          { class: "panel stack" },
          h("div", { class: "topbar" }, h("h2", { text: "보유 칩 순위" }), h("button", { class: "ghost", text: "기록·리더보드 →", onclick: () => go("/records") })),
          board ? rankList(board.chips.slice(0, 5)) : h("p", { class: "muted", text: "불러오는 중…" }),
        ),
      ),
    );
  };

  render();
  paintRestore();
  const restoreTimer = window.setInterval(paintRestore, 1000);
  void api<Leaderboard>("leaderboard")
    .then((value) => {
      board = value;
      render();
    })
    .catch(() => {});

  // 방금 테이블에서 나온 경우 칩 반환이 조금 늦을 수 있어 다시 확인한다
  let rechecks = 60;
  let recheckTimer = 0;
  const recheck = () => {
    if (!me.seat || rechecks-- <= 0) return;
    recheckTimer = window.setTimeout(async () => {
      me = await api<MeInfo>("me").catch(() => me);
      render();
      recheck();
    }, 1500);
  };
  recheck();

  return () => {
    disposed = true;
    clearInterval(restoreTimer);
    clearTimeout(recheckTimer);
    stopQueue();
  };
};

export const blindText = (level: number): string => {
  const { sb, bb } = BLIND_LEVELS[level]!;
  return `${sb}/${bb}`;
};
