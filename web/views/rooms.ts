/** 방 게임 탭: 방 목록과 방 만들기. 목록은 자동으로 다시 묻지 않고 들어올 때와 새로고침 때만 받는다. */
import type { MeInfo, RoomSummary } from "../../shared/protocol.ts";
import { BLIND_LEVELS, MAX_SEATS, ROOM, TIMING, buyinRange } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { go } from "../app.ts";
import { chips, h, toast } from "../dom.ts";
import { blindText, buyinField, segmented, tabBar } from "./lobby.ts";

type Tab = "list" | "create";

/** 테이블에 다녀와도 보던 탭을 유지한다 */
let tab: Tab = "list";

export function createRoomPanel(context: { me: () => MeInfo; rerender: () => void }) {
  let list: RoomSummary[] | null = null;
  let selected: string | null = null;
  let joinBuyin = 0;
  let createBuyin = 0;
  let level = 0;
  let turnSeconds: number = ROOM.turnSecondsDefault;
  let busy = false;
  // 화면을 다시 그려도 입력한 글자가 남도록 입력칸은 한 번만 만든다
  const title = h("input", { placeholder: "방 제목 (비우면 '내 닉네임의 방')", maxLength: ROOM.titleMax, "aria-label": "방 제목" });
  const secret = (placeholder: string, label: string) =>
    h("input", { type: "password", placeholder, maxLength: ROOM.passwordMax, autocomplete: "off", "aria-label": label });
  const newPassword = secret(`비밀번호 ${ROOM.passwordMin}자 이상 (비우면 누구나 입장)`, "새 방 비밀번호");
  const joinPassword = secret("방 비밀번호", "입장 비밀번호");

  const refresh = async () => {
    try {
      list = await api<RoomSummary[]>("rooms");
      if (!list.some((r) => r.tableId === selected)) selected = null;
      context.rerender();
    } catch (error) {
      toast((error as Error).message);
    }
  };

  const showTab = (next: Tab) => {
    tab = next;
    if (next === "list") void refresh();
    context.rerender();
  };

  /** 입장·관전·만들기. screen은 성공했을 때 옮겨 갈 화면 */
  const enter = async (path: string, body: unknown, screen: "table" | "watch" = "table") => {
    if (busy) return;
    busy = true;
    try {
      const { tableId } = await api<{ tableId: string }>(path, body);
      newPassword.value = joinPassword.value = "";
      go(`/${screen}/${tableId}`);
    } catch (error) {
      toast((error as Error).message);
      // 그사이 방이 없어졌거나 가득 찼을 수 있다
      await refresh();
    } finally {
      busy = false;
    }
  };

  const joinForm = (room: RoomSummary, full: boolean): HTMLElement => {
    const field = full ? null : buyinField(room.level, context.me().balance, joinBuyin, (v) => (joinBuyin = v));
    if (field && field.value !== null) joinBuyin = field.value;
    const watch = () => void enter("rooms/watch", { tableId: room.tableId, password: joinPassword.value }, "watch");
    return h(
      "form",
      {
        class: "room-join stack",
        onsubmit: (e: Event) => {
          e.preventDefault();
          if (full) watch();
          else void enter("rooms/join", { tableId: room.tableId, password: joinPassword.value, buyin: joinBuyin });
        },
      },
      room.locked ? joinPassword : null,
      field?.element,
      h(
        "div",
        { class: "room-actions" },
        full ? null : h("button", { type: "submit", class: "primary", text: "입장하기", disabled: field!.value === null }),
        h("button", { type: "button", text: "👁 관전하기", onclick: watch }),
      ),
      h("p", { class: "muted small", text: "관전하면 모든 플레이어의 패가 보입니다. 칩은 들지 않습니다." }),
    );
  };

  const roomItem = (room: RoomSummary): HTMLElement => {
    const full = room.humans + room.bots >= MAX_SEATS;
    const open = selected === room.tableId;
    const state = full ? "가득 참" : room.started ? "게임 중" : "대기 중";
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
            joinBuyin = 0;
            joinPassword.value = "";
            context.rerender();
          },
        },
        h("strong", { text: `${room.locked ? "🔒 " : ""}${room.title}` }),
        h("small", { text: `${blindText(room.level)} · ⏱ ${room.turnSeconds}초 · 방장 ${room.host}${room.bots ? ` · AI ${room.bots}` : ""}` }),
        h(
          "span",
          { class: "room-state" },
          h("b", { class: "num", text: `${room.humans + room.bots}/${MAX_SEATS}` }),
          h("span", { class: `room-badge ${!full && !room.started ? "open-seat" : ""}`, text: state }),
        ),
      ),
      open ? joinForm(room, full) : null,
    );
  };

  const listPanel = (): HTMLElement =>
    h(
      "section",
      { class: "panel stack" },
      h(
        "div",
        { class: "topbar" },
        h("h2", { text: list ? `열린 방 ${list.length}개` : "방 목록" }),
        h("button", { type: "button", text: "새로고침", onclick: () => void refresh() }),
      ),
      list === null
        ? h("p", { class: "muted", text: "불러오는 중…" })
        : list.length === 0
          ? h(
              "div",
              { class: "stack empty-state" },
              h("p", { class: "muted", text: "열린 방이 없습니다." }),
              h("button", { type: "button", class: "primary", text: "첫 방 만들기", onclick: () => showTab("create") }),
            )
          : h("ul", { class: "room-list" }, list.map(roomItem)),
    );

  const createPanel = (): HTMLElement => {
    const field = buyinField(level, context.me().balance, createBuyin, (v) => (createBuyin = v));
    if (field.value !== null) createBuyin = field.value;
    return h(
      "form",
      {
        class: "panel stack",
        onsubmit: (e: Event) => {
          e.preventDefault();
          void enter("rooms", { title: title.value, password: newPassword.value, level, buyin: createBuyin, turnSeconds });
        },
      },
      h("h2", { text: "새 방 만들기" }),
      title,
      newPassword,
      segmented(
        "블라인드",
        BLIND_LEVELS.map((_, i) => ({ value: i, text: blindText(i), hint: `바이인 ${chips(buyinRange(i).min)}~` })),
        level,
        (v) => {
          level = v;
          createBuyin = 0;
          context.rerender();
        },
      ),
      segmented<number>(
        "개인 턴 제한시간",
        ROOM.turnSecondsOptions.map((s) => ({ value: s, text: `${s}초` })),
        turnSeconds,
        (v) => {
          turnSeconds = v;
          context.rerender();
        },
      ),
      h("p", { class: "muted small", text: `한 차례의 시간입니다. 넘기면 개인 타임뱅크(최대 ${TIMING.timebankMaxMs / 1000}초)를 쓰고, 그것도 다 쓰면 자동으로 체크 또는 폴드됩니다.` }),
      field.element,
      h("button", { type: "submit", class: "primary big", text: "방 만들기", disabled: field.value === null }),
    );
  };

  return {
    refresh,
    render: (): HTMLElement =>
      h(
        "div",
        { class: "play" },
        tabBar<Tab>("방 메뉴", [{ value: "list", text: "방 목록" }, { value: "create", text: "＋ 방 만들기" }], tab, showTab, "sub"),
        tab === "list" ? listPanel() : createPanel(),
      ),
  };
}
