/** 로비의 방 목록과 방 만들기. 목록은 자동으로 다시 묻지 않고 들어올 때와 새로고침 때만 받는다. */
import type { MeInfo, RoomSummary } from "../../shared/protocol.ts";
import { BLIND_LEVELS, MAX_SEATS, ROOM, buyinRange } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { go } from "../app.ts";
import { chips, h, toast } from "../dom.ts";
import { blindText, buyinField, segmented } from "./lobby.ts";

export function createRoomPanel(context: { me: () => MeInfo; rerender: () => void }) {
  let list: RoomSummary[] | null = null;
  let selected: string | null = null;
  let joinBuyin = 0;
  let createBuyin = 0;
  let level = 0;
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

  const enter = async (path: string, body: unknown) => {
    if (busy) return;
    busy = true;
    try {
      const { tableId } = await api<{ tableId: string }>(path, body);
      newPassword.value = joinPassword.value = "";
      go(`/table/${tableId}`);
    } catch (error) {
      toast((error as Error).message);
      // 그사이 방이 없어졌거나 가득 찼을 수 있다
      await refresh();
    } finally {
      busy = false;
    }
  };

  const joinForm = (room: RoomSummary): HTMLElement => {
    const field = buyinField(room.level, context.me().balance, joinBuyin, (v) => (joinBuyin = v));
    if (field.value !== null) joinBuyin = field.value;
    return h(
      "form",
      {
        class: "room-join stack",
        onsubmit: (e: Event) => {
          e.preventDefault();
          void enter("rooms/join", { tableId: room.tableId, password: joinPassword.value, buyin: joinBuyin });
        },
      },
      room.locked ? joinPassword : null,
      field.element,
      h("button", { type: "submit", class: "primary", text: "입장하기", disabled: field.value === null }),
    );
  };

  const roomItem = (room: RoomSummary): HTMLElement => {
    const full = room.humans + room.bots >= MAX_SEATS;
    const open = selected === room.tableId && !full;
    return h(
      "li",
      { class: `room-item ${open ? "open" : ""}` },
      h(
        "button",
        {
          type: "button",
          class: "room-row",
          disabled: full,
          "aria-expanded": String(open),
          onclick: () => {
            selected = open ? null : room.tableId;
            joinBuyin = 0;
            joinPassword.value = "";
            context.rerender();
          },
        },
        h("strong", { text: `${room.locked ? "🔒 " : ""}${room.title}` }),
        h("small", { text: `${blindText(room.level)} · 방장 ${room.host}${room.bots ? ` · AI ${room.bots}` : ""}` }),
        h("span", { class: "room-state" }, h("b", { class: "num", text: `${room.humans + room.bots}/${MAX_SEATS}` }), full ? "가득 참" : room.started ? "게임 중" : "대기 중"),
      ),
      open ? joinForm(room) : null,
    );
  };

  const render = (): HTMLElement[] => {
    const field = buyinField(level, context.me().balance, createBuyin, (v) => (createBuyin = v));
    if (field.value !== null) createBuyin = field.value;
    return [
      h(
        "section",
        { class: "panel stack" },
        h("div", { class: "topbar" }, h("h2", { text: "방 목록" }), h("button", { type: "button", text: "새로고침", onclick: () => void refresh() })),
        list === null
          ? h("p", { class: "muted", text: "불러오는 중…" })
          : list.length === 0
            ? h("p", { class: "muted", text: "열린 방이 없습니다. 아래에서 만들어 보세요." })
            : h("ul", { class: "room-list" }, list.map(roomItem)),
      ),
      h(
        "form",
        {
          class: "panel stack",
          onsubmit: (e: Event) => {
            e.preventDefault();
            void enter("rooms", { title: title.value, password: newPassword.value, level, buyin: createBuyin });
          },
        },
        h("h2", { text: "방 만들기" }),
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
        field.element,
        h("button", { type: "submit", class: "primary big", text: "방 만들기", disabled: field.value === null }),
      ),
    ];
  };

  return { refresh, render: () => h("div", { class: "play" }, render()) };
}
