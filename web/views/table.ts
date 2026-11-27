import type { Card } from "../../shared/cards.ts";
import type { Action, ActionKind, LegalActions, Street } from "../../shared/engine.ts";
import { handName, scoreHand } from "../../shared/evaluator.ts";
import type { ClientMessage, CloseReason, SeatView, ServerMessage, TableView } from "../../shared/protocol.ts";
import { BLIND_LEVELS, EMOTES, MAX_SEATS, ROOM, TIMING } from "../../shared/rules.ts";
import { checkVersion, go, showOverlay, type View } from "../app.ts";
import { cardBack, cardEl, deckToggle } from "../cards.ts";
import { chips, h, toast } from "../dom.ts";
import { createChatPanel } from "../chat.ts";
import { createHandGuide } from "../hand-guide.ts";
import { createHandLog } from "../hand-log.ts";
import { settingsButton } from "../settings.ts";
import { openChannel } from "../socket.ts";
import { createTableSounds } from "../table-sounds.ts";
import { blindText } from "./lobby.ts";

const ACTION_TEXT: Record<ActionKind, string> = { fold: "폴드", check: "체크", call: "콜", bet: "벳", raise: "레이즈" };

const CLOSE_TEXT: Record<CloseReason, string> = {
  left: "테이블에서 나왔습니다.",
  disconnected: "연결이 오래 끊겨 테이블에서 나왔습니다.",
  sitout: "자리를 오래 비워 테이블에서 나왔습니다.",
  busted: "테이블 칩을 모두 잃었습니다.",
  closed: "테이블이 종료됐습니다.",
  maintenance: "서버 점검으로 테이블이 종료됐습니다.",
  banned: "계정이 정지돼 테이블에서 나왔습니다.",
  "not-seated": "이미 끝난 테이블입니다.",
  "not-watching": "관전할 수 없습니다. 방 목록에서 다시 관전하기를 눌러 주세요.",
  joined: "게임에 참가해서 관전이 끝났습니다.",
};

const STREET_TEXT: Record<Exclude<Street, "complete">, string> = { preflop: "프리플랍", flop: "플랍", turn: "턴", river: "리버" };

/** 올인으로 여러 장이 한 번에 깔릴 때 한 장씩 보이는 간격 */
const DEAL_STAGGER_MS = 350;

type PreAction = "checkfold" | "callany" | null;

/** 지금까지 보이는 카드로 만들어진 족보 이름 */
const currentHand = (hole: Card[], board: Card[]): string => handName(scoreHand([...hole, ...board]));

export const tableView: View = (root, tableId) => mountTable(root, tableId, false);
export const watchView: View = (root, tableId) => mountTable(root, tableId, true);

/** watching이면 관전 화면: 모두의 패가 보이고 행동은 할 수 없다 */
function mountTable(root: HTMLElement, tableId: string, watching: boolean): () => void {
  let view: TableView | null = null;
  /** 서버 시각 - 내 시각 */
  let clockOffset = 0;
  let preAction: PreAction = null;
  let preHand = 0;
  let controlsKey = "";
  let sentKey = "";
  let lastBoard = { handNo: 0, count: 0 };
  let celebratedHand = 0;
  let bankedHand = 0;
  let leaving = false;
  let overlay: HTMLElement | null = null;
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => (timers.delete(id), fn()), ms);
    timers.add(id);
  };

  const title = h("span", { class: "muted" });
  const board = h("div", { class: "board", "aria-label": "공개 카드" });
  const potMain = h("div", { class: "pot num" });
  const potSide = h("div", { class: "side-pots" });
  const message = h("div", { class: "table-message", role: "status" });
  const seatLayer = h("div", { class: "seats" });
  const fx = h("div", { class: "fx" });
  const felt = h("div", { class: "felt" }, h("div", { class: "center" }, potMain, board, potSide, message));
  const stage = h("div", { class: "stage" }, felt, seatLayer, fx);
  const connection = h("div", { class: "connection", text: "연결 중…" });
  const notice = h("div", { class: "notice" });
  const controls = h("div", { class: "controls" });
  const emoteBar = h(
    "div",
    { class: "emote-bar", hidden: true },
    EMOTES.map((emoji, id) => h("button", { type: "button", text: emoji, onclick: () => send({ t: "emote", id }) })),
  );
  const log = createHandLog();
  const guide = createHandGuide();
  const chat = createChatPanel({ watching, send: (text) => channel.send({ t: "chat", text }) });
  const sounds = createTableSounds(DEAL_STAGGER_MS / 1000);
  /** 족보 버튼. 열면 지금 내 족보가 보이게 한다 */
  const guideToggle = (): HTMLButtonElement => {
    const button = panelToggle(guide.element, "족보", "족보 보기");
    button.addEventListener("click", () => !guide.element.hidden && guide.reveal());
    return button;
  };
  /** 상단의 열고 닫는 버튼. 열려 있으면 눌린 모양이 된다. 패널은 한 번에 하나만 연다 */
  const panels: { panel: HTMLElement; button: HTMLButtonElement }[] = [];
  const panelToggle = (panel: HTMLElement, text: string, label: string): HTMLButtonElement => {
    const button = h("button", {
      type: "button",
      class: "tool",
      text,
      "aria-label": label,
      "aria-pressed": "false",
      onclick: () => {
        const open = panel.hidden;
        for (const p of panels) {
          p.panel.hidden = !(open && p.panel === panel);
          p.button.setAttribute("aria-pressed", String(!p.panel.hidden));
        }
      },
    });
    panels.push({ panel, button });
    return button;
  };

  /** 채팅 버튼. 방에서만 보이고, 닫혀 있는 동안 온 말은 숫자로 알린다 */
  const chatToggle = panelToggle(chat.element, "💬", "채팅");
  chatToggle.classList.add("chat-toggle");
  chatToggle.hidden = !watching;
  chatToggle.append(chat.badge);
  chatToggle.addEventListener("click", () => !chat.element.hidden && chat.opened());

  root.replaceChildren(
    h(
      "main",
      { class: `table-page ${watching ? "spectating" : ""}` },
      h(
        "header",
        { class: "topbar" },
        h("button", { class: "ghost", text: "나가기", onclick: () => leave() }),
        title,
        h(
          "nav",
          {},
          deckToggle(),
          guideToggle(),
          panelToggle(log.element, "기록", "핸드 진행 기록"),
          chatToggle,
          watching ? null : panelToggle(emoteBar, "🙂", "이모티콘"),
          settingsButton("tool"),
        ),
      ),
      connection,
      emoteBar,
      log.element,
      guide.element,
      chat.element,
      stage,
      notice,
      controls,
    ),
  );

  const send = (m: ClientMessage) => channel.send(m);

  const leave = () => {
    if (!view) return go("/");
    if (watching) {
      leaving = true;
      send({ t: "leave" });
      return go("/");
    }
    const inHand = view.street !== "waiting" && view.street !== "complete";
    const warning = view.mode === "ai" ? "나가면 AI 대전이 끝납니다." : "";
    // 브라우저 확인창 대신 같은 버튼을 한 번 더 누르는 방식
    if (inHand && !leaving) {
      leaving = true;
      toast(`${warning} 진행 중인 핸드는 폴드됩니다. 나가려면 한 번 더 누르세요.`.trim());
      later(() => (leaving = false), 3000);
      return;
    }
    leaving = true;
    // 칩 반환이 핸드 종료까지 미뤄지는 경우 로비에서 안내를 바꾼다
    sessionStorage.setItem("leftTable", tableId);
    send({ t: "leave" });
    later(() => go("/"), 1500);
  };

  const sendAction = (action: Action) => {
    if (!view?.you?.legal) return;
    const key = `${view.handNo}:${view.actionSeq}`;
    if (sentKey === key) return;
    sentKey = key;
    send({ t: "action", handNo: view.handNo, seq: view.actionSeq, action });
    controls.querySelectorAll("button").forEach((b) => (b.disabled = true));
  };

  /** 화면 아래 가운데(pos-0)에 둘 자리. 관전자는 0번 자리 */
  const anchor = () => view!.you?.seat ?? 0;
  const position = (seat: number) => (seat - anchor() + MAX_SEATS) % MAX_SEATS;

  const seatEl = (s: SeatView, winners: Map<number, number>, best: Set<Card>, revealDelay: number): HTMLElement => {
    const v = view!;
    const mine = s.seat === v.you?.seat;
    const winAmount = winners.get(s.seat);
    const shownName = v.result?.hands.find((x) => x.seat === s.seat)?.name;
    // 관전자에게는 플랍부터 각자의 지금 족보를 보여준다
    const liveName = !v.you && !v.result && v.board.length >= 3 && s.cards && s.hasCards ? currentHand(s.cards, v.board) : undefined;
    const classes = [
      "seat",
      `pos-${position(s.seat)}`,
      mine ? "mine" : "",
      s.status,
      v.turn?.seat === s.seat ? "turn" : "",
      winAmount !== undefined ? "winner" : "",
      s.connected ? "" : "offline",
    ];
    let label = "";
    /** 배지 모양을 정하는 종류 */
    let kind = "";
    if (winAmount !== undefined) [label, kind] = [`+${chips(winAmount)}`, "win"];
    else if (!s.connected) [label, kind] = ["연결 끊김", "away"];
    else if (s.status === "sitout") [label, kind] = ["자리 비움", "away"];
    else if (s.status === "allin") [label, kind] = ["올인", "allin"];
    else if (s.lastAction) [label, kind] = [ACTION_TEXT[s.lastAction.action], s.lastAction.action];
    else if (s.status === "waiting" && v.street !== "waiting") [label, kind] = ["다음 핸드부터", "away"];
    const bb = BLIND_LEVELS[v.level]!.bb;

    let hole: HTMLElement[] = [];
    if (s.cards) hole = s.cards.map((c) => cardEl(c, best.size ? (best.has(c) ? "best" : "dim") : ""));
    else if (s.hasCards) hole = [cardBack(), cardBack()];

    const el = h(
      "div",
      { class: classes.filter(Boolean).join(" ") },
      h("div", { class: `hole ${s.status === "folded" ? "folded" : ""}` }, hole),
      h(
        "div",
        { class: "plate" },
        h("div", { class: "ring" }),
        h(
          "div",
          { class: "name" },
          v.button === s.seat ? h("span", { class: "dealer", text: "D", title: "딜러 버튼" }) : null,
          // 이름이 길어 잘려도 보이도록 이름 앞에 둔다
          v.room?.hostSeat === s.seat ? h("span", { class: "host-mark", text: "★", title: "방장", role: "img", "aria-label": "방장" }) : null,
          s.name,
          s.isBot ? h("span", { class: "tag", text: "AI" }) : null,
        ),
        h("div", { class: "stack-chips num" }, chips(s.stack), h("small", { text: `${Math.floor(s.stack / bb)}BB` })),
        h("div", { class: "label" }, label ? h("span", { class: `badge ${kind}`, text: label }) : null),
        shownName && winAmount !== undefined
          ? h("div", { class: "hand-name", text: shownName })
          : liveName
            ? h("div", { class: "hand-name live", text: liveName })
            : null,
      ),
      s.bet > 0 ? h("div", { class: "bet num", text: chips(s.bet) }) : null,
    );
    el.dataset.seat = String(s.seat);
    if (winAmount !== undefined) el.style.setProperty("--reveal-delay", `${revealDelay}ms`);
    return el;
  };

  const flyChips = (winners: Map<number, number>, delay: number) => {
    for (const [seat, amount] of winners) {
      later(() => {
        const target = seatLayer.querySelector(`[data-seat="${seat}"] .plate`);
        if (!target) return;
        const from = potMain.getBoundingClientRect();
        const to = target.getBoundingClientRect();
        const origin = stage.getBoundingClientRect();
        const chip = h("div", { class: "flying-chip num", text: chips(amount) });
        chip.style.left = `${from.left + from.width / 2 - origin.left}px`;
        chip.style.top = `${from.top + from.height / 2 - origin.top}px`;
        fx.append(chip);
        const dx = to.left + to.width / 2 - (from.left + from.width / 2);
        const dy = to.top + to.height / 2 - (from.top + from.height / 2);
        const duration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 700;
        chip.animate(
          [
            { transform: "translate(-50%, -50%)", opacity: 1 },
            { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`, opacity: 0.2 },
          ],
          { duration, easing: "ease-in-out", fill: "forwards" },
        ).onfinish = () => chip.remove();
      }, delay + 500);
    }
  };

  const paint = () => {
    const v = view!;
    title.replaceChildren(
      h("strong", { class: "room-title", text: v.room ? `${v.room.locked ? "🔒 " : ""}${v.room.title}` : "AI 대전" }),
      h("span", {
        class: "num",
        text: [
          blindText(v.level),
          v.room ? `⏱${v.room.turnSeconds}초` : "",
          v.handNo ? `#${v.handNo}` : "",
          v.room?.spectators ? `👁${v.room.spectators}` : "",
        ].filter(Boolean).join(" · "),
      }),
    );

    const own = v.you ? v.seats.find((s) => s.seat === v.you!.seat) : undefined;
    guide.highlight(own?.cards && own.hasCards ? currentHand(own.cards, v.board) : null);

    // 새로 깔리는 카드에만 애니메이션
    const previous = lastBoard.handNo === v.handNo ? lastBoard.count : 0;
    const fresh = Math.max(0, v.board.length - previous);
    const revealDelay = fresh > 1 && v.result ? fresh * DEAL_STAGGER_MS : 0;
    lastBoard = { handNo: v.handNo, count: v.board.length };

    const winners = new Map(v.result?.winners.map((w) => [w.seat, w.amount]) ?? []);
    // 메인 팟 승자의 족보 5장을 강조
    const mainWinner = v.result?.pots[0]?.winners[0]?.seat;
    const best = new Set<Card>(v.result?.hands.find((x) => x.seat === mainWinner)?.best ?? []);

    const slots: HTMLElement[] = [];
    for (let i = 0; i < 5; i++) {
      const card = v.board[i];
      if (card === undefined) {
        slots.push(h("div", { class: "card slot" }));
        continue;
      }
      const el = cardEl(card, [i >= previous ? "dealt" : "", best.size ? (best.has(card) ? "best" : "dim") : ""].join(" "));
      if (i >= previous) el.style.animationDelay = `${(i - previous) * DEAL_STAGGER_MS}ms`;
      slots.push(el);
    }
    board.replaceChildren(...slots);

    potMain.replaceChildren(
      ...(v.street === "waiting" || v.street === "complete" ? [] : [h("span", { class: "street-tag", text: STREET_TEXT[v.street] })]),
      ...(v.potTotal > 0 ? [h("span", { class: "pot-amount", text: `팟 ${chips(v.potTotal)}` })] : []),
    );
    const shownPots = v.pots.length > 1 ? v.pots : (v.result?.pots.length ?? 0) > 1 ? v.result!.pots : [];
    potSide.replaceChildren(
      ...shownPots.map((p, i) => h("span", { class: "num", text: `${i === 0 ? "메인" : `사이드 ${i}`} ${chips(p.amount)}` })),
    );

    if (v.result) {
      // 메인 팟 승자만 이름으로 적는다. 사이드 팟 승자는 자리의 +금액으로 보인다.
      const main = v.result.pots[0]?.winners ?? [];
      const names = main.map((w) => v.seats.find((s) => s.seat === w.seat)?.name ?? "").filter(Boolean);
      const others = v.result.winners.length - main.length;
      const handName = v.result.hands.find((x) => x.seat === mainWinner)?.name;
      const who = names.length > 2 ? `${names.length}명이 나눠` : names.join(", ");
      message.textContent = `${who} 승리${others > 0 ? ` 외 ${others}명` : ""}${handName ? ` · ${handName}` : ""}`;
      message.style.animationDelay = `${revealDelay}ms`;
      message.classList.add("result");
    } else {
      message.classList.remove("result");
      const idle = v.room?.waiting ? `대기실 · ${v.seats.length}/${MAX_SEATS}명` : v.seats.length < 2 ? "다른 플레이어를 기다리는 중" : "곧 시작합니다";
      message.textContent = v.street === "waiting" ? idle : "";
    }

    stage.classList.toggle("waiting-room", !!v.room?.waiting);
    const rows: HTMLElement[] = v.seats.map((s) => seatEl(s, winners, best, revealDelay));
    for (let i = 0; i < MAX_SEATS; i++) {
      const seat = (anchor() + i) % MAX_SEATS;
      if (!v.seats.some((s) => s.seat === seat)) rows.push(h("div", { class: `seat empty pos-${i}` }, h("div", { class: "plate" }, "빈 자리")));
    }
    seatLayer.replaceChildren(...rows);

    if (v.result && celebratedHand !== v.handNo) {
      celebratedHand = v.handNo;
      flyChips(winners, revealDelay);
    }

    if (v.you?.banked && bankedHand !== v.handNo) {
      bankedHand = v.handNo;
      toast(`바이인을 넘는 ${chips(v.you.banked)}칩은 잔고로 옮겼습니다`);
    }

    paintControls();
    tick();
  };

  // ───────── 행동 버튼 ─────────

  const raiseControls = (legal: LegalActions): { quick: HTMLElement; button: HTMLButtonElement } => {
    const v = view!;
    const me = v.seats.find((s) => s.seat === v.you!.seat)!;
    const { minRaiseTo: min, maxRaiseTo: max } = legal;
    const isBet = me.bet + legal.callAmount === 0;
    let amount = min;
    const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
    /** 콜한 뒤의 팟을 기준으로 한 레이즈 총액 */
    const potSized = (fraction: number) => clamp(me.bet + legal.callAmount + fraction * (v.potTotal + legal.callAmount));

    const button = h("button", { class: "primary action" });
    const slider = h("input", { type: "range", min: String(min), max: String(max), step: "1", value: String(min), disabled: min === max, "aria-label": "레이즈 금액" });
    const input = h("input", { type: "number", class: "num", min: String(min), max: String(max), inputMode: "numeric", "aria-label": "레이즈 금액 직접 입력" });
    const set = (n: number, source?: HTMLInputElement) => {
      amount = clamp(n);
      if (source !== slider) slider.value = String(amount);
      if (source !== input) input.value = String(amount);
      button.textContent = `${amount === max ? "올인" : isBet ? "벳" : "레이즈"} ${chips(amount)}`;
    };
    slider.addEventListener("input", () => set(Number(slider.value), slider));
    input.addEventListener("input", () => set(Number(input.value), input));
    input.addEventListener("change", () => set(Number(input.value)));
    button.addEventListener("click", () => sendAction({ type: isBet ? "bet" : "raise", amount }));
    set(min);

    const quick = h(
      "div",
      { class: "raise-panel" },
      h(
        "div",
        { class: "quick" },
        h("button", { type: "button", text: "½팟", onclick: () => set(potSized(0.5)) }),
        h("button", { type: "button", text: "¾팟", onclick: () => set(potSized(0.75)) }),
        h("button", { type: "button", text: "팟", onclick: () => set(potSized(1)) }),
        h("button", { type: "button", text: "올인", onclick: () => set(max) }),
      ),
      h("div", { class: "slider-row" }, slider, input),
    );
    return { quick, button };
  };

  const preCheckbox = (value: Exclude<PreAction, null>, text: string): HTMLElement => {
    const box = h("input", { type: "checkbox", checked: preAction === value });
    box.addEventListener("change", () => {
      preAction = box.checked ? value : null;
      controlsKey = "";
      paintControls();
    });
    return h("label", { class: "pre" }, box, text);
  };

  /** 시작 전 방의 아래쪽 영역. 방장에게는 AI와 시작 버튼을 보여준다 */
  const waitingPanel = (room: NonNullable<TableView["room"]>): HTMLElement => {
    const v = view!;
    const host = v.seats.find((s) => s.seat === room.hostSeat)?.name ?? "";
    if (room.hostSeat !== v.you!.seat) {
      return h("p", { class: "room-wait", role: "status", text: `방장 ${host}님이 시작하기를 기다리는 중입니다` });
    }
    return h(
      "div",
      { class: "room-host" },
      h("p", { class: "muted small", text: room.canStart ? "모두 모였으면 시작하세요" : `${ROOM.minPlayers}명 이상이면 시작할 수 있습니다. 친구를 기다리거나 AI를 넣으세요` }),
      h(
        "div",
        { class: "action-row" },
        h("button", { class: "action", text: "AI 추가", disabled: !room.canAddBot, onclick: () => send({ t: "addbot" }) }),
        h("button", { class: "action", text: "AI 빼기", disabled: !room.canRemoveBot, onclick: () => send({ t: "removebot" }) }),
        h("button", { class: "action primary", text: "게임 시작", disabled: !room.canStart, onclick: () => send({ t: "start" }) }),
      ),
    );
  };

  function paintControls(): void {
    const v = view!;
    const you = v.you;
    if (!you) {
      if (controlsKey === "watch") return;
      controlsKey = "watch";
      controls.replaceChildren(h("p", { class: "room-wait", role: "status", text: "👁 관전 중 · 모든 플레이어의 패가 보입니다" }));
      return;
    }
    if (v.room?.waiting) {
      const r = v.room;
      const key = `room:${r.hostSeat}:${r.canStart}:${r.canAddBot}:${r.canRemoveBot}:${v.seats.map((s) => s.name).join()}`;
      if (key === controlsKey) return;
      controlsKey = key;
      controls.replaceChildren(waitingPanel(r));
      return;
    }
    const legal = you.legal;
    const me = v.seats.find((s) => s.seat === you.seat)!;
    if (preHand !== v.handNo) {
      preHand = v.handNo;
      preAction = null;
    }

    if (legal && preAction && !you.sittingOut) {
      const action: Action = legal.canCheck ? { type: "check" } : { type: preAction === "callany" ? "call" : "fold" };
      preAction = null;
      controlsKey = "";
      controls.replaceChildren();
      later(() => sendAction(action), 250);
      return;
    }

    const waiting = !legal && me.hasCards && me.status === "playing" && !v.result && v.street !== "waiting";
    // 슬라이더를 만지는 중에 다른 소식이 와도 버튼을 다시 만들지 않는다
    const key = legal ? `turn:${v.handNo}:${v.actionSeq}:${legal.canRaise}` : waiting ? "pre" : "idle";
    if (key === controlsKey) return;
    controlsKey = key;

    if (legal) {
      // 콜해서 본전이 되려면 필요한 승률 = 낼 칩 / 콜한 뒤의 팟
      const odds = legal.canCheck ? 0 : Math.round((legal.callAmount / (v.potTotal + legal.callAmount)) * 100);
      const buttons = h(
        "div",
        { class: "action-row" },
        h("button", { class: "action fold", text: "폴드", onclick: () => sendAction({ type: "fold" }) }),
        legal.canCheck
          ? h("button", { class: "action call", text: "체크", onclick: () => sendAction({ type: "check" }) })
          : h(
              "button",
              { class: "action call", onclick: () => sendAction({ type: "call" }) },
              `콜 ${chips(legal.callAmount)}`,
              h("small", { text: `필요 승률 약 ${odds}%` }),
            ),
      );
      if (legal.canRaise) {
        const raise = raiseControls(legal);
        buttons.append(raise.button);
        controls.replaceChildren(raise.quick, buttons);
      } else controls.replaceChildren(buttons);
    } else if (waiting) {
      controls.replaceChildren(h("div", { class: "pre-row" }, preCheckbox("checkfold", "체크/폴드"), preCheckbox("callany", "아무거나 콜")));
    } else controls.replaceChildren();
  }

  /** 남은 시간 링, 알림줄처럼 시간이 지나면 바뀌는 것 */
  function tick(): void {
    const v = view;
    if (!v) return;
    const now = Date.now() + clockOffset;
    const turnSeat = v.turn ? seatLayer.querySelector<HTMLElement>(`[data-seat="${v.turn.seat}"]`) : null;
    let bankText = "";
    if (v.turn && turnSeat) {
      const { startedAt, baseDeadline, deadline } = v.turn;
      const usingBank = now > baseDeadline && deadline > baseDeadline;
      const fraction = usingBank
        ? (deadline - now) / TIMING.timebankMaxMs
        : (baseDeadline - now) / Math.max(1, baseDeadline - startedAt);
      turnSeat.style.setProperty("--time", String(Math.max(0, Math.min(1, fraction))));
      turnSeat.classList.toggle("bank", usingBank);
      if (v.turn.seat === v.you?.seat && v.you.legal) {
        const left = Math.max(0, Math.ceil(((usingBank ? deadline : baseDeadline) - now) / 1000));
        bankText = usingBank ? `타임뱅크 ${left}초` : `내 차례 ${left}초`;
        // 타임뱅크가 남아 있으면 기본 시간이 끝나기 전에, 쓰는 중이면 마지막에 알린다
        sounds.countdown(left);
      }
    }

    const wanted: { key: string; build: () => HTMLElement }[] = [];
    // 내 카드와 공개 카드로 지금 만들어진 족보
    const me = v.seats.find((s) => s.seat === v.you?.seat);
    if (me?.cards && me.hasCards && !v.result) {
      const name = currentHand(me.cards, v.board);
      wanted.push({ key: `hand:${name}`, build: () => h("span", { class: "my-hand" }, "내 패 ", h("strong", { text: name })) });
    }
    if (v.you?.sittingOut) {
      wanted.push({ key: "sitin", build: () => h("button", { class: "primary", text: "자리 비움 중 · 복귀하기", onclick: () => send({ t: "sitin" }) }) });
    }
    // 게임 중에 혼자 남은 방장은 AI를 불러 계속할 수 있다
    if (v.room && !v.room.waiting && v.room.canAddBot && v.seats.length < ROOM.minPlayers) {
      wanted.push({ key: "addbot", build: () => h("button", { text: "AI 추가", onclick: () => send({ t: "addbot" }) }) });
    }
    if (bankText) wanted.push({ key: "time", build: () => h("span", { class: "time-left" }) });
    // 버튼을 매번 새로 만들면 누르는 순간 사라질 수 있어, 구성이 바뀔 때만 교체
    const keys = wanted.map((w) => w.key).join();
    if (notice.dataset.keys !== keys) {
      notice.dataset.keys = keys;
      notice.replaceChildren(...wanted.map((w) => w.build()));
    }
    const time = notice.querySelector(".time-left");
    if (time) time.textContent = bankText;
  }

  /** 자리 위에 잠깐 띄우는 말풍선 */
  const showBubble = (seat: number, className: string, text: string, ms: number) => {
    const target = seatLayer.querySelector(`[data-seat="${seat}"] .plate`);
    if (!target) return;
    const to = target.getBoundingClientRect();
    const origin = stage.getBoundingClientRect();
    // 같은 사람의 이전 말풍선은 바꿔 끼운다
    fx.querySelector(`.${className}[data-from="${seat}"]`)?.remove();
    const bubble = h("div", { class: className, text });
    bubble.dataset.from = String(seat);
    bubble.style.left = `${to.left + to.width / 2 - origin.left}px`;
    bubble.style.top = `${to.top - origin.top}px`;
    fx.append(bubble);
    // 가장자리 자리의 긴 말풍선이 화면 밖으로 나가지 않게 안으로 민다
    const box = bubble.getBoundingClientRect();
    const spill = Math.max(0, origin.left + 4 - box.left) - Math.max(0, box.right - (origin.right - 4));
    if (spill) bubble.style.left = `${parseFloat(bubble.style.left) + spill}px`;
    later(() => bubble.remove(), ms);
  };

  const finished = (reason: CloseReason) => {
    channel.close();
    controls.replaceChildren();
    notice.replaceChildren();
    connection.hidden = true;
    for (const p of panels) p.panel.hidden = true;
    view = null;
    if (leaving) return go("/");
    overlay ??= showOverlay(watching ? "관전 종료" : "게임 종료", CLOSE_TEXT[reason], "로비로", () => go("/"));
  };

  const channel = openChannel<ServerMessage>(`/ws/table/${tableId}${watching ? "?watch=1" : ""}`, {
    message: (m) => {
      if (m.t === "state") {
        checkVersion(m.minClientVersion);
        view = m.view;
        chatToggle.hidden = !m.view.room;
        clockOffset = m.view.serverNow - Date.now();
        log.add(m.view, m.events);
        sounds.update(m.view, m.events);
        paint();
      } else if (m.t === "emote") {
        sounds.emote();
        showBubble(m.seat, "emote-bubble", EMOTES[m.id] ?? "", 2200);
      } else if (m.t === "chatlog") chat.load(m.lines);
      else if (m.t === "chat") {
        chat.add(m.line, m.line.seat !== null && m.line.seat === view?.you?.seat);
        // 채팅창을 닫아 두어도 누가 말했는지 보이게 한다
        if (m.line.seat !== null && chat.element.hidden) showBubble(m.line.seat, "chat-bubble", m.line.text, 4000);
      }
      else if (m.t === "closed") finished(m.reason);
      else if (m.t === "error" && chat.refused(m.message)) toast(m.message);
      else {
        // 같은 요청이 두 번 도착한 경우는 알리지 않는다
        if (m.message !== "이미 지난 요청입니다") toast(m.message);
        sentKey = "";
        controlsKey = "";
        if (view) paintControls();
      }
    },
    status: (connected) => {
      connection.hidden = connected;
      connection.textContent = "연결이 끊겼습니다. 다시 연결하는 중…";
      if (connected) {
        sentKey = "";
        controlsKey = "";
      }
    },
    ended: (code) => {
      if (overlay) return;
      if (code === 4001) {
        overlay = showOverlay("다른 창에서 접속했습니다", "이 창의 연결은 종료됐습니다.", "여기서 이어하기", () => location.reload());
      } else finished("closed");
    },
  });

  const interval = window.setInterval(tick, 200);

  return () => {
    clearInterval(interval);
    for (const id of timers) clearTimeout(id);
    channel.close();
    overlay?.remove();
  };
}
