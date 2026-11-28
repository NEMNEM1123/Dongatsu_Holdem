/** 원카드의 AI전 설정, 방 목록, 방 만들기 화면 */
import type { MeInfo, OneCardRoomSummary } from "../../shared/protocol.ts";
import { ONECARD, ROOM } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { go } from "../app.ts";
import { chips, h, toast } from "../dom.ts";
import { segmented } from "./lobby.ts";

export function createOneCardPanel(context: { me: () => MeInfo; rerender: () => void }) {
  let list: OneCardRoomSummary[] | null = null;
  let selected: string | null = null;
  let stake: number = ONECARD.stakes[0];
  let bots = 2;
  let busy = false;
  // 화면을 다시 그려도 입력한 글자가 남도록 입력칸은 한 번만 만든다
  const title = h("input", { placeholder: "방 제목 (비우면 '내 닉네임의 방')", maxLength: ROOM.titleMax, "aria-label": "방 제목" });
  const secret = (placeholder: string, label: string) =>
    h("input", { type: "password", placeholder, maxLength: ROOM.passwordMax, autocomplete: "off", "aria-label": label });
  const newPassword = secret(`비밀번호 ${ROOM.passwordMin}자 이상 (비우면 누구나 입장)`, "새 방 비밀번호");
  const joinPassword = secret("방 비밀번호", "입장 비밀번호");

  const refresh = async () => {
    try {
      list = await api<OneCardRoomSummary[]>("onecard/rooms");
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
      go(`/onecard/${tableId}`);
    } catch (error) {
      toast((error as Error).message);
      if (list) await refresh();
    } finally {
      busy = false;
    }
  };

  const stakeField = () =>
    segmented<number>(
      "참가 칩",
      ONECARD.stakes.map((s) => ({ value: s, text: chips(s) })),
      stake,
      (v) => {
        stake = v;
        context.rerender();
      },
    );

  const startButton = (text: string) => {
    const short = context.me().balance < stake;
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

  const aiPanel = () => {
    const prize = Math.floor((stake * ONECARD.aiPayoutPercent[bots]!) / 100);
    return form(
      () => void enter("onecard/ai", { stake, bots }),
      h("h2", { text: "AI와 원카드" }),
      segmented<number>(
        "AI 인원",
        Array.from({ length: ONECARD.maxPlayers - 1 }, (_, i) => ({ value: i + 1, text: `${i + 1}명` })),
        bots,
        (v) => {
          bots = v;
          context.rerender();
        },
      ),
      stakeField(),
      h("p", { class: "muted small", text: `이기면 ${chips(prize)}칩을 받고, 지면 참가 칩을 잃습니다.` }),
      startButton(`${chips(stake)}칩 걸고 시작`),
    );
  };

  const createPanel = () =>
    form(
      () => void enter("onecard/rooms", { title: title.value, password: newPassword.value, stake }),
      h("h2", { text: "원카드 방 만들기" }),
      title,
      newPassword,
      stakeField(),
      h("p", { class: "muted small", text: `${ONECARD.minPlayers}~${ONECARD.maxPlayers}명이 같은 칩을 걸고, 1등이 모두 가져갑니다. 시작 전에 나가면 돌려받습니다.` }),
      startButton("방 만들기"),
    );

  const roomItem = (room: OneCardRoomSummary): HTMLElement => {
    const full = room.players >= ONECARD.maxPlayers;
    const closed = full || room.started;
    const open = selected === room.tableId;
    const short = context.me().balance < room.stake;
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
        h("small", { text: `참가 ${chips(room.stake)}칩 · 방장 ${room.host}` }),
        h(
          "span",
          { class: "room-state" },
          h("b", { class: "num", text: `${room.players}/${ONECARD.maxPlayers}` }),
          h("span", { class: `room-badge ${closed ? "" : "open-seat"}`, text: room.started ? "게임 중" : full ? "가득 참" : "대기 중" }),
        ),
      ),
      open &&
        h(
          "form",
          {
            class: "room-join stack",
            onsubmit: (e: Event) => {
              e.preventDefault();
              void enter("onecard/rooms/join", { tableId: room.tableId, password: joinPassword.value });
            },
          },
          !closed && room.locked ? joinPassword : null,
          closed
            ? h("p", { class: "muted small", text: "지금은 들어갈 수 없습니다." })
            : h("button", { type: "submit", class: "primary", text: short ? "잔고가 부족합니다" : `${chips(room.stake)}칩 걸고 입장`, disabled: short }),
        ),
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
        h("button", { type: "button", text: "새로고침", onclick: () => void refresh() }),
      ),
      list === null
        ? h("p", { class: "muted", text: "불러오는 중…" })
        : list.length === 0
          ? h(
              "div",
              { class: "stack empty-state" },
              h("p", { class: "muted", text: "열린 방이 없습니다." }),
              h("button", { type: "button", class: "primary", text: "첫 방 만들기", onclick: () => go("/game/onecard/create") }),
            )
          : h("ul", { class: "room-list" }, list.map(roomItem)),
    );

  return {
    refresh,
    render: (screen: "ai" | "rooms" | "create"): HTMLElement => ({ ai: aiPanel, rooms: listPanel, create: createPanel })[screen](),
  };
}
