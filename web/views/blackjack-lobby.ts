/** 블랙잭의 혼자 하기, AI 설정, 방 목록, 방 만들기 화면 */
import type { BlackjackRoomSummary, MeInfo } from "../../shared/protocol.ts";
import { BLACKJACK_TABLE, ROOM } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { go } from "../app.ts";
import { chips, h, toast } from "../dom.ts";
import { createBlackjackPanel } from "./blackjack.ts";
import { segmented } from "./lobby.ts";

export type BlackjackScreen = "solo" | "ai" | "rooms" | "create";

export function createBlackjackLobby(context: { me: () => MeInfo; changed: () => Promise<void>; rerender: () => void }) {
  const solo = createBlackjackPanel({ balance: () => context.me().balance, changed: context.changed });
  let list: BlackjackRoomSummary[] | null = null;
  let selected: string | null = null;
  let buyin: number = BLACKJACK_TABLE.buyins[0];
  let bots = 2;
  let busy = false;
  // 화면을 다시 그려도 입력한 글자가 남도록 입력칸은 한 번만 만든다
  const title = h("input", { placeholder: "방 제목 (비우면 '내 닉네임의 방')", maxLength: ROOM.titleMax, "aria-label": "방 제목" });
  const secret = (placeholder: string, label: string) =>
    h("input", { type: "password", placeholder, maxLength: ROOM.passwordMax, autocomplete: "off", "aria-label": label });
  const newPassword = secret(`비밀번호 ${ROOM.passwordMin}자 이상 (비우면 누구나 입장)`, "새 방 비밀번호");
  const joinPassword = secret("방 비밀번호", "입장 비밀번호");

  const refreshList = async () => {
    try {
      list = await api<BlackjackRoomSummary[]>("blackjack/rooms");
      if (!list.some((r) => r.tableId === selected)) selected = null;
      context.rerender();
    } catch (error) {
      toast((error as Error).message);
    }
  };

  const refresh = (screen: "solo" | "rooms") => (screen === "solo" ? solo.refresh() : refreshList());

  const enter = async (path: string, body: unknown) => {
    if (busy) return;
    busy = true;
    try {
      const { tableId } = await api<{ tableId: string }>(path, body);
      newPassword.value = joinPassword.value = "";
      go(`/bjtable/${tableId}`);
    } catch (error) {
      toast((error as Error).message);
      if (list) await refreshList();
    } finally {
      busy = false;
    }
  };

  const buyinField = () =>
    segmented<number>(
      "가지고 앉을 칩",
      BLACKJACK_TABLE.buyins.map((v) => ({ value: v, text: chips(v) })),
      buyin,
      (v) => {
        buyin = v;
        context.rerender();
      },
    );

  const submitButton = (text: string) => {
    const short = context.me().balance < buyin;
    return h("button", { type: "submit", class: "primary big", text: short ? "잔고가 부족합니다" : text, disabled: short });
  };

  const form = (submit: () => void, ...children: Parameters<typeof h>[2][]) =>
    h(
      "form",
      {
        class: "panel stack",
        onsubmit: (e: Event) => {
          e.preventDefault();
          submit();
        },
      },
      ...children,
    );

  const note = "나갈 때 남은 칩은 잔고로 돌아옵니다.";

  const aiPanel = () =>
    form(
      () => void enter("blackjack/table/ai", { bots, buyin }),
      h("h2", { text: "AI와 함께 블랙잭" }),
      segmented<number>(
        "AI 인원",
        Array.from({ length: BLACKJACK_TABLE.maxBots }, (_, i) => ({ value: i + 1, text: `${i + 1}명` })),
        bots,
        (v) => {
          bots = v;
          context.rerender();
        },
      ),
      buyinField(),
      h("p", { class: "muted small", text: `AI가 같은 테이블에서 함께 합니다. AI의 승패는 내 칩에 영향이 없습니다. ${note}` }),
      submitButton("AI와 시작"),
    );

  const createPanel = () =>
    form(
      () => void enter("blackjack/rooms", { title: title.value, password: newPassword.value, buyin }),
      h("h2", { text: "블랙잭 방 만들기" }),
      title,
      newPassword,
      buyinField(),
      h("p", { class: "muted small", text: `최대 ${BLACKJACK_TABLE.maxPlayers}명이 같은 딜러와 겨루고, 칩은 각자 정산합니다. ${note}` }),
      submitButton("방 만들기"),
    );

  const roomItem = (room: BlackjackRoomSummary): HTMLElement => {
    const full = room.players >= BLACKJACK_TABLE.maxPlayers;
    const open = selected === room.tableId;
    return h(
      "li",
      { class: `room-item ${open ? "open" : ""}` },
      h(
        "button",
        {
          type: "button",
          class: "room-row",
          "aria-expanded": String(open),
          onclick: () => {
            selected = open ? null : room.tableId;
            joinPassword.value = "";
            context.rerender();
          },
        },
        h("strong", { text: `${room.locked ? "🔒 " : ""}${room.title}` }),
        h("small", { text: `먼저 앉은 사람 ${room.host}` }),
        h(
          "span",
          { class: "room-state" },
          h("b", { class: "num", text: `${room.players}/${BLACKJACK_TABLE.maxPlayers}` }),
          h("span", { class: `room-badge ${full ? "" : "open-seat"}`, text: full ? "가득 참" : "입장 가능" }),
        ),
      ),
      open &&
        (full
          ? h("p", { class: "room-join muted small", text: "지금은 들어갈 수 없습니다." })
          : h(
              "form",
              {
                class: "room-join stack",
                onsubmit: (e: Event) => {
                  e.preventDefault();
                  void enter("blackjack/rooms/join", { tableId: room.tableId, password: joinPassword.value, buyin });
                },
              },
              room.locked ? joinPassword : null,
              buyinField(),
              submitButton("입장하기"),
            )),
    );
  };

  const listPanel = () =>
    h(
      "section",
      { class: "panel stack room-panel" },
      h(
        "div",
        { class: "topbar" },
        h("h2", { text: list ? `열린 방 ${list.length}개` : "방 목록" }),
        h("button", { type: "button", text: "새로고침", onclick: () => void refreshList() }),
      ),
      list === null
        ? h("p", { class: "muted", text: "불러오는 중…" })
        : list.length === 0
          ? h(
              "div",
              { class: "stack empty-state" },
              h("p", { class: "muted", text: "열린 방이 없습니다." }),
              h("button", { type: "button", class: "primary", text: "첫 방 만들기", onclick: () => go("/game/blackjack/create") }),
            )
          : h("ul", { class: "room-list" }, list.map(roomItem)),
    );

  const panels: Record<BlackjackScreen, () => HTMLElement> = { solo: () => solo.render(), ai: aiPanel, rooms: listPanel, create: createPanel };

  return {
    refresh,
    dispose: () => solo.dispose(),
    render: (screen: BlackjackScreen): HTMLElement => panels[screen](),
  };
}
