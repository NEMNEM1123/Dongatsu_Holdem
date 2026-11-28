/** 원카드 게임 화면. 판정은 전부 서버가 하고, 화면은 받은 값만 그린다. */
import type { Card } from "../../shared/cards.ts";
import { rankOf, suitOf } from "../../shared/cards.ts";
import { RANK_SUIT_CHANGE, isJoker } from "../../shared/onecard.ts";
import type { CloseReason, OneCardClientMessage, OneCardServerMessage, OneCardView } from "../../shared/protocol.ts";
import { ONECARD } from "../../shared/rules.ts";
import { checkVersion, go, type View } from "../app.ts";
import { cardBack, deckToggle } from "../cards.ts";
import { chips, h, toast } from "../dom.ts";
import { SUIT_LABELS, SUIT_SYMBOLS, oneCardEl, oneCardRules, oneCardText } from "../onecard-ui.ts";
import { openChannel } from "../socket.ts";
import { play } from "../sound.ts";

const REASONS: Partial<Record<CloseReason, string>> = {
  disconnected: "연결이 끊겨 방에서 나왔습니다",
  sitout: "시간을 연달아 넘겨 탈락했습니다",
  closed: "방이 닫혔습니다",
  maintenance: "점검으로 방이 닫혔습니다",
  banned: "계정이 정지되어 방에서 나왔습니다",
  "not-seated": "끝났거나 참가하지 않은 방입니다",
};

export const oneCardView: View = (root, tableId) => {
  let view: OneCardView | null = null;
  let ended: string | null = null;
  let connected = true;
  let leaving = false;
  /** 7을 내려고 고른 상태 */
  let choosing: Card | null = null;
  /** 같은 차례에 두 번 보내지 않는다 */
  let sentTurn = -1;
  /** 서버 시계 - 내 시계 */
  let offset = 0;

  const toLobby = () => go("/");

  const channel = openChannel<OneCardServerMessage>(`/ws/onecard/${encodeURIComponent(tableId)}`, {
    message: (message) => {
      if (message.t === "state") {
        checkVersion(message.minClientVersion);
        const previous = view;
        view = message.view;
        offset = view.serverNow - Date.now();
        if (view.table?.turnNo !== previous?.table?.turnNo) {
          choosing = null;
          if (previous?.table) play("deal");
        }
        const mine = view.table?.turn === view.you.seat;
        if (mine && !view.result && previous?.table?.turn !== view.you.seat) play("turn");
        if (view.result && !previous?.result && view.result.winnerSeat === view.you.seat) play("win");
        render();
      } else if (message.t === "error") {
        sentTurn = -1;
        toast(message.message);
      } else if (message.t === "closed") {
        if (leaving) return toLobby();
        ended = REASONS[message.reason] ?? "방에서 나왔습니다";
        render();
      }
    },
    status: (value) => {
      connected = value;
      sentTurn = -1;
      render();
    },
    ended: (code) => {
      if (code === 4001) ended = "다른 창에서 접속해 이 창의 연결을 끊었습니다";
      render();
    },
  });

  const send = (message: OneCardClientMessage) => channel.send(message);

  const act = (message: OneCardClientMessage & { turnNo: number }) => {
    if (sentTurn === message.turnNo) return;
    // K를 내면 차례가 이어지지만 turnNo는 늘어난다
    sentTurn = message.turnNo;
    send(message);
  };

  const leave = () => {
    const playing = view && !view.waiting && !view.result && !view.seats[view.you.seat]!.out;
    if (ended || view?.result) return toLobby();
    if (playing && !leaveArmed) {
      // 실수로 누르면 칩을 잃으므로 한 번 더 확인한다
      leaveArmed = true;
      toast(`지금 나가면 참가 칩 ${chips(view!.stake)}을 잃습니다. 나가려면 한 번 더 누르세요`);
      window.setTimeout(() => (leaveArmed = false), 3000);
      return;
    }
    leaving = true;
    send({ t: "leave" });
    // 연결이 끊겨 있어도 로비로는 갈 수 있게 한다
    window.setTimeout(() => leaving && toLobby(), 1500);
  };
  let leaveArmed = false;

  const clickCard = (card: Card) => {
    const table = view!.table!;
    if (!isJoker(card) && rankOf(card) === RANK_SUIT_CHANGE) {
      choosing = card;
      render();
    } else act({ t: "play", turnNo: table.turnNo, card });
  };

  const opponents = (v: OneCardView) =>
    h(
      "ul",
      { class: "oc-players" },
      v.seats.map((s, i) =>
        h(
          "li",
          { class: `${v.table?.turn === i && !v.result ? "turn" : ""} ${s.out ? "out" : ""}` },
          h("span", { class: "name", text: `${s.isHost ? "👑 " : ""}${s.name}${i === v.you.seat ? " (나)" : ""}` }),
          h("strong", {
            class: "num",
            text: v.waiting ? (s.connected ? "대기" : "접속 중…") : s.out ? "탈락" : `${s.count}장`,
          }),
          !s.connected && !s.out && !v.waiting ? h("small", { class: "muted", text: "연결 끊김" }) : null,
        ),
      ),
    );

  const center = (v: OneCardView) => {
    const table = v.table!;
    const suit = table.suit;
    const changed = !isJoker(table.top) && suit !== null && suit !== suitOf(table.top);
    return h(
      "div",
      { class: "oc-felt" },
      h(
        "div",
        { class: "oc-piles" },
        h("div", { class: "tut-group" }, h("span", { class: "label", text: `덱 ${table.deckCount}` }), cardBack()),
        h("div", { class: "tut-group" }, h("span", { class: "label", text: "바닥" }), oneCardEl(table.top)),
      ),
      changed ? h("p", { class: "oc-tag", text: `무늬 변경 → ${SUIT_SYMBOLS[suit!]} ${SUIT_LABELS[suit!]}` }) : null,
      table.attack ? h("p", { class: "oc-tag attack", text: `⚔ 공격 ${table.attack}장` }) : null,
      !v.result && h("p", { class: "muted small", text: `${table.dir === 1 ? "→ 정방향" : "← 역방향"} · ${v.seats[table.turn]!.name} 님 차례` }),
    );
  };

  const timeLeft = h("span", { class: "time-left num" });
  const tick = () => {
    const left = view?.deadline && !view.result ? Math.max(0, Math.ceil((view.deadline - offset - Date.now()) / 1000)) : null;
    timeLeft.textContent = left === null ? "" : `⏱ ${left}초`;
  };
  const timer = window.setInterval(tick, 250);

  const myArea = (v: OneCardView) => {
    const table = v.table!;
    const mine = table.turn === v.you.seat;
    if (v.seats[v.you.seat]!.out) return h("p", { class: "muted", text: "파산했습니다. 결과가 나올 때까지 볼 수 있습니다." });
    return h(
      "div",
      { class: "stack" },
      h("div", { class: "notice" }, h("strong", { text: mine ? "내 차례입니다" : "상대 차례를 기다리는 중" }), timeLeft),
      h(
        "div",
        { class: "oc-hand" },
        v.you.hand
          .slice()
          .sort((a, b) => suitOf(a) - suitOf(b) || a - b)
          .map((card) => {
            const ok = v.you.playable.includes(card);
            return h(
              "button",
              {
                type: "button",
                class: `oc-card ${ok ? "ok" : ""} ${choosing === card ? "picked" : ""}`,
                "aria-label": `${oneCardText(card)}${ok ? " 내기" : ""}`,
                disabled: !ok,
                onclick: () => clickCard(card),
              },
              oneCardEl(card),
            );
          }),
      ),
      choosing !== null
        ? h(
            "div",
            { class: "oc-suits", role: "group", "aria-label": "바꿀 무늬" },
            SUIT_SYMBOLS.map((symbol, suit) =>
              h("button", {
                type: "button",
                class: `suit-${suit}`,
                text: `${symbol} ${SUIT_LABELS[suit]}`,
                onclick: () => act({ t: "play", turnNo: table.turnNo, card: choosing!, suit }),
              }),
            ),
          )
        : h("button", {
            type: "button",
            class: "primary big",
            text: table.attack ? `공격 받기 (${table.attack}장)` : "카드 받기",
            disabled: !mine,
            onclick: () => act({ t: "draw", turnNo: table.turnNo }),
          }),
    );
  };

  const resultPanel = (v: OneCardView) => {
    const won = v.result!.winnerSeat === v.you.seat;
    return h(
      "section",
      { class: "panel stack oc-result" },
      h("h2", { text: won ? "🎉 승리!" : v.result!.winnerSeat < 0 ? "파산했습니다" : `${v.result!.winnerName} 님 승리` }),
      h("p", { text: won ? `${chips(v.result!.prize)}칩을 받았습니다 (참가 ${chips(v.stake)})` : `참가 칩 ${chips(v.stake)}을 잃었습니다` }),
      h("button", { type: "button", class: "primary big", text: "로비로", onclick: toLobby }),
    );
  };

  function body(): (HTMLElement | null | false)[] {
    if (ended && !view?.result) {
      return [h("section", { class: "panel stack" }, h("p", { text: ended }), h("button", { type: "button", class: "primary", text: "로비로", onclick: toLobby }))];
    }
    if (!view) return [h("p", { class: "muted", text: "접속하는 중…" })];
    const v = view;
    return [
      h("p", { class: "muted small num", text: `참가 ${chips(v.stake)}칩 · 1등 상금 ${chips(v.prize)}칩` }),
      opponents(v),
      v.result && resultPanel(v),
      v.table && center(v),
      !v.result && v.callSeat !== null && !v.seats[v.you.seat]!.out
        ? h("button", {
            type: "button",
            class: "oc-shout",
            text: v.callSeat === v.you.seat ? "📣 원카드! (내가 먼저 외치기)" : `📣 원카드! (${v.seats[v.callSeat]!.name} 잡기)`,
            onclick: () => send({ t: "call" }),
          })
        : null,
      v.waiting
        ? h(
            "section",
            { class: "panel stack" },
            h("p", { text: `참가자를 기다리는 중입니다 (${v.seats.length}/${ONECARD.maxPlayers})` }),
            v.canStart
              ? h("button", { type: "button", class: "primary big", text: "게임 시작", onclick: () => send({ t: "start" }) })
              : h("p", { class: "muted small", text: `${ONECARD.minPlayers}명이 모이면 방장이 시작합니다. 시작 전에 나가면 칩을 돌려받습니다.` }),
          )
        : !v.result && myArea(v),
      v.table && h("ul", { class: "oc-log", "aria-live": "polite" }, v.log.slice(-4).map((l) => h("li", { text: l.text }))),
    ];
  }

  function render(): void {
    root.replaceChildren(
      h(
        "main",
        { class: "page onecard" },
        h(
          "header",
          { class: "topbar" },
          h("button", { type: "button", class: "ghost", text: "← 나가기", onclick: leave }),
          h("h1", { class: "logo", text: view?.mode === "room" ? view.title : "원카드" }),
          h("nav", {}, deckToggle()),
        ),
        !connected && !ended ? h("p", { class: "connection", text: "다시 연결하는 중…" }) : null,
        ...body(),
        oneCardRules(),
      ),
    );
    tick();
  }

  render();
  return () => {
    leaving = false;
    clearInterval(timer);
    channel.close();
  };
};
