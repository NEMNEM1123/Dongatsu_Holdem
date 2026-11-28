/** 블랙잭 테이블 화면(AI 모드·방). 카드와 칩 계산은 전부 서버가 한다. */
import type { BlackjackOutcome } from "../../shared/blackjack.ts";
import type { BlackjackClientMessage, BlackjackServerMessage, BlackjackTableView, CloseReason } from "../../shared/protocol.ts";
import { BLACKJACK, BLACKJACK_TABLE } from "../../shared/rules.ts";
import { checkVersion, go, type View } from "../app.ts";
import { cardBack, cardEl, deckToggle } from "../cards.ts";
import { chips, h, toast } from "../dom.ts";
import { openChannel } from "../socket.ts";
import { play } from "../sound.ts";

const REASONS: Partial<Record<CloseReason, string>> = {
  disconnected: "연결이 끊겨 테이블에서 나왔습니다",
  sitout: "베팅을 하지 않아 테이블에서 나왔습니다",
  busted: "칩이 부족해 테이블에서 나왔습니다",
  closed: "테이블이 닫혔습니다",
  maintenance: "점검으로 테이블이 닫혔습니다",
  banned: "계정이 정지되어 테이블에서 나왔습니다",
  "not-seated": "닫혔거나 앉아 있지 않은 테이블입니다",
};

const RESULT: Record<BlackjackOutcome, string> = { blackjack: "블랙잭!", win: "승리", push: "무승부", lose: "패배" };

const BET_CHOICES = [10, 100, 500, BLACKJACK.maxBet];

export const blackjackTableView: View = (root, tableId) => {
  let view: BlackjackTableView | null = null;
  let ended: string | null = null;
  let connected = true;
  let leaving = false;
  /** 같은 상태에서 두 번 보내지 않는다 */
  let sent = "";
  /** 서버 시계 - 내 시계 */
  let offset = 0;

  const toLobby = () => go("/");

  const channel = openChannel<BlackjackServerMessage>(`/ws/blackjack/${encodeURIComponent(tableId)}`, {
    message: (message) => {
      if (message.t === "state") {
        checkVersion(message.minClientVersion);
        const previous = view;
        view = message.view;
        offset = view.serverNow - Date.now();
        if (previous && view.version !== previous.version) play("deal");
        if (view.turn === view.you.seat && previous?.turn !== view.you.seat) play("turn");
        const mine = view.seats[view.you.seat]!;
        if (view.phase === "result" && previous?.phase !== "result" && (mine.outcome === "win" || mine.outcome === "blackjack")) play("win");
        render();
      } else if (message.t === "error") {
        sent = "";
        toast(message.message);
      } else if (message.t === "closed") {
        if (leaving) return toLobby();
        ended = REASONS[message.reason] ?? "테이블에서 나왔습니다";
        render();
      }
    },
    status: (value) => {
      connected = value;
      sent = "";
      render();
    },
    ended: (code) => {
      if (code === 4001) ended = "다른 창에서 접속해 이 창의 연결을 끊었습니다";
      render();
    },
  });

  const send = (message: BlackjackClientMessage) => channel.send(message);

  const once = (key: string, message: BlackjackClientMessage) => {
    if (sent === key) return;
    sent = key;
    send(message);
  };

  let leaveArmed = false;
  const leave = () => {
    if (ended || !view) return toLobby();
    const staked = view.phase === "playing" && view.seats[view.you.seat]!.bet > 0;
    if (staked && !leaveArmed) {
      leaveArmed = true;
      toast("지금 나가면 이번 판은 스탠드로 처리됩니다. 나가려면 한 번 더 누르세요");
      window.setTimeout(() => (leaveArmed = false), 3000);
      return;
    }
    leaving = true;
    send({ t: "leave" });
    // 연결이 끊겨 있어도 로비로는 갈 수 있게 한다
    window.setTimeout(() => leaving && toLobby(), 1500);
  };

  const timeLeft = h("span", { class: "time-left num" });
  const tick = () => {
    const left = view?.deadline ? Math.max(0, Math.ceil((view.deadline - offset - Date.now()) / 1000)) : null;
    timeLeft.textContent = left === null ? "" : `⏱ ${left}초`;
  };
  const timer = window.setInterval(tick, 250);

  const cards = (list: HTMLElement[]) => h("div", { class: "bj-cards" }, list);

  const dealer = (v: BlackjackTableView) =>
    h(
      "div",
      { class: "bj-felt bj-dealer" },
      h("span", { class: "label", text: v.dealer.length ? `딜러 ${v.dealerTotal}${v.dealerHidden ? " + ?" : ""}` : "딜러" }),
      cards(
        v.dealer.length
          ? [...v.dealer.map((c) => cardEl(c)), ...(v.dealerHidden ? [cardBack()] : [])]
          : [cardBack(), cardBack()],
      ),
    );

  const seats = (v: BlackjackTableView) =>
    h(
      "ul",
      { class: "bj-seats" },
      v.seats.map((s, i) => {
        const net = s.payout - s.bet;
        const status = s.outcome
          ? `${s.total > 21 ? "버스트 · " : ""}${RESULT[s.outcome]} ${net > 0 ? `+${chips(net)}` : net < 0 ? chips(net) : ""}`
          : s.bet
            ? `베팅 ${chips(s.bet)}`
            : v.phase === "betting"
              ? "베팅 대기"
              : "다음 판부터";
        return h(
          "li",
          { class: `${v.turn === i ? "turn" : ""} ${i === v.you.seat ? "mine" : ""} ${s.connected ? "" : "offline"}` },
          h(
            "div",
            { class: "bj-seat-head" },
            h("span", { class: "name", text: `${s.name}${i === v.you.seat ? " (나)" : s.isBot ? " (AI)" : ""}` }),
            s.stack === null ? null : h("small", { class: "muted num", text: `${chips(s.stack)}칩` }),
          ),
          s.hand.length ? cards(s.hand.map((c) => cardEl(c))) : null,
          h("span", {
            class: `bj-status ${s.outcome === "win" || s.outcome === "blackjack" ? "won" : ""}`,
            text: s.hand.length ? `${s.total}점 · ${status}` : status,
          }),
        );
      }),
    );

  const controls = (v: BlackjackTableView) => {
    const mine = v.seats[v.you.seat]!;
    if (v.phase === "betting" && !mine.bet) {
      return h(
        "div",
        { class: "stack" },
        h("div", { class: "notice" }, h("strong", { text: "걸 칩을 고르세요" }), timeLeft),
        h(
          "div",
          { class: "bj-bets", role: "group", "aria-label": "베팅" },
          BET_CHOICES.map((amount) =>
            h("button", {
              type: "button",
              class: "num",
              text: chips(amount),
              disabled: amount > v.you.stack,
              onclick: () => once(`bet:${v.roundNo}`, { t: "bet", roundNo: v.roundNo, amount }),
            }),
          ),
        ),
      );
    }
    if (v.phase === "playing" && v.turn === v.you.seat) {
      const button = (move: "hit" | "stand" | "double", text: string, disabled = false, extra = "") =>
        h("button", {
          type: "button",
          class: `action ${extra}`,
          text,
          disabled,
          onclick: () => once(`act:${v.version}`, { t: "act", version: v.version, move }),
        });
      return h(
        "div",
        { class: "stack" },
        h("div", { class: "notice" }, h("strong", { text: "내 차례입니다" }), timeLeft),
        h("div", { class: "action-row" }, button("hit", "히트", false, "primary"), button("stand", "스탠드"), button("double", "더블", !v.you.canDouble)),
      );
    }
    const text =
      v.phase === "result"
        ? "잠시 후 다음 판을 시작합니다"
        : v.phase === "betting"
          ? "다른 사람의 베팅을 기다리는 중"
          : v.turn === null
            ? ""
            : `${v.seats[v.turn]!.name} 님 차례`;
    return h("div", { class: "notice" }, h("span", { class: "muted", text }), v.phase === "result" ? null : timeLeft);
  };

  function body(): (HTMLElement | null)[] {
    if (ended) {
      return [h("section", { class: "panel stack" }, h("p", { text: ended }), h("button", { type: "button", class: "primary", text: "로비로", onclick: toLobby }))];
    }
    if (!view) return [h("p", { class: "muted", text: "접속하는 중…" })];
    return [
      dealer(view),
      seats(view),
      controls(view),
      h("p", {
        class: "muted small",
        text: `블랙잭 3:2 · 딜러는 ${BLACKJACK.dealerStandsOn}부터 멈춤 · 첫 베팅 뒤 ${BLACKJACK_TABLE.betMs / 1000}초 안에 걸기 · 차례 ${BLACKJACK_TABLE.turnMs / 1000}초`,
      }),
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
          h("h1", { class: "logo", text: view?.mode === "room" ? view.title : "블랙잭" }),
          h("nav", {}, deckToggle()),
        ),
        !connected && !ended ? h("p", { class: "connection", text: "다시 연결하는 중…" }) : null,
        ...body(),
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
