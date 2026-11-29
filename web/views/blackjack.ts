/**
 * 블랙잭. 카드와 칩 계산은 전부 서버가 하고, 화면은 받은 값만 그린다.
 * 로비가 다시 그려져도 상태가 유지되도록 같은 요소를 계속 쓴다.
 */
import type { BlackjackMove } from "../../shared/blackjack.ts";
import type { BlackjackView } from "../../shared/protocol.ts";
import { BLACKJACK } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { handList, moveButtons, netText, RESULT } from "../blackjack-ui.ts";
import { cardBack, cardEl } from "../cards.ts";
import { chips, h, toast } from "../dom.ts";
import { play } from "../sound.ts";

const BET_KEY = "blackjackBet";
const BET_CHOICES = [10, 100, 500, BLACKJACK.maxBet];

/** 인슈어런스까지 합친 이번 판의 손익 */
const netOf = (game: BlackjackView): number => game.payout - game.bet - game.insurance;

function resultText(game: BlackjackView): string {
  const [first] = game.hands;
  const net = netOf(game);
  const money = net === 0 && !game.insurance ? " (건 칩 반환)" : ` ${netText(net)}`;
  const head =
    game.hands.length > 1 ? `${game.hands.length}핸드 합계` : `${first!.total > 21 ? "버스트 · " : ""}${RESULT[first!.outcome!]}`;
  const insured = game.insurance ? ` · 인슈어런스 ${game.dealerTotal === 21 && game.dealer.length === 2 ? "적중" : "실패"}` : "";
  return `${head}${money}${insured}`;
}

function statusText(game: BlackjackView | null): string {
  if (!game) return "21에 더 가까운 쪽이 이깁니다";
  if (game.phase === "over") return resultText(game);
  if (game.phase === "insurance") return "딜러 앞면이 A입니다. 인슈어런스를 들까요?";
  return `베팅 ${chips(game.bet)}${game.insurance ? ` · 인슈어런스 ${chips(game.insurance)}` : ""}`;
}

export function createBlackjackPanel(context: { balance: () => number; changed: () => Promise<void> }) {
  const element = h("section", { class: "panel stack bj" });
  let game: BlackjackView | null = null;
  let bet = Number(localStorage.getItem(BET_KEY)) || BET_CHOICES[1]!;
  /** 요청 중에는 버튼을 잠근다 */
  let busy = false;
  let disposed = false;

  const side = (label: string, cards: HTMLElement[]) => [h("span", { class: "label", text: label }), h("div", { class: "bj-cards" }, cards)];

  const inPlay = () => game !== null && game.phase !== "over";

  const felt = () => {
    const playing = inPlay();
    const label = !game ? "나" : game.hands.length > 1 ? "내 핸드" : `나 ${game.hands[0]!.total}`;
    return h(
      "div",
      { class: "bj-felt" },
      side(
        game ? `딜러 ${game.dealerTotal}${playing ? " + ?" : ""}` : "딜러",
        game ? [...game.dealer.map((c) => cardEl(c)), ...(playing ? [cardBack()] : [])] : [cardBack(), cardBack()],
      ),
      h("p", { class: `bj-result ${game?.phase === "over" ? "done" : ""}`, role: "status", text: statusText(game) }),
      game ? [h("span", { class: "label", text: label }), handList(game.hands, game.active)] : side(label, [cardBack(), cardBack()]),
    );
  };

  const betControls = () => {
    const balance = context.balance();
    return [
      h(
        "div",
        { class: "bj-bets", role: "group", "aria-label": "베팅" },
        BET_CHOICES.map((value) =>
          h("button", {
            type: "button",
            class: "num",
            text: chips(value),
            "aria-pressed": String(value === bet),
            disabled: busy,
            onclick: () => {
              bet = value;
              localStorage.setItem(BET_KEY, String(value));
              paint();
            },
          }),
        ),
      ),
      h("button", {
        type: "button",
        class: "primary big",
        text: balance < bet ? "잔고가 부족합니다" : `${chips(bet)}칩 걸고 ${game ? "한 판 더" : "시작"}`,
        disabled: busy || balance < bet,
        onclick: () => void start(),
      }),
    ];
  };

  const paint = () => {
    if (!BET_CHOICES.includes(bet)) bet = BET_CHOICES[1]!;
    element.replaceChildren(
      felt(),
      ...(inPlay()
        ? [
            moveButtons({
              moves: game!.moves,
              insurance: game!.phase === "insurance",
              bet: game!.bet,
              busy,
              act: (move) => void act(move),
            }),
          ]
        : betControls()),
      h("p", {
        class: "muted small",
        text: `블랙잭 3:2 · 딜러는 ${BLACKJACK.dealerStandsOn}부터 멈춤 · 스플릿 최대 ${BLACKJACK.maxHands}핸드 · 인슈어런스 2:1`,
      }),
    );
  };

  /** 진행 중이던 판을 이어 받는다. 방금 끝난 판의 결과는 화면에 남겨 둔다 */
  const refresh = async () => {
    if (busy) return;
    try {
      const saved = (await api<{ game: BlackjackView | null }>("blackjack")).game;
      if (disposed || busy) return;
      if (saved || inPlay()) game = saved;
      paint();
    } catch (error) {
      toast((error as Error).message);
    }
  };

  const send = async (path: string, body: unknown) => {
    if (busy) return;
    busy = true;
    paint();
    let failed = false;
    try {
      game = await api<BlackjackView>(path, body);
      play(game.phase === "over" && netOf(game) > 0 ? "win" : "deal");
    } catch (error) {
      failed = true;
      toast((error as Error).message);
    }
    busy = false;
    if (disposed) return;
    // 서버와 어긋났을 수 있으면 다시 받아 온다
    if (failed) await refresh();
    paint();
    await context.changed().catch(() => {});
  };

  const start = () => send("blackjack/start", { bet });
  const act = (move: BlackjackMove) => send("blackjack/act", { id: game!.id, version: game!.version, move });

  paint();
  return {
    render: () => {
      // 잔고가 바뀌었을 수 있어 버튼 상태를 다시 그린다
      paint();
      return element;
    },
    refresh,
    dispose: () => {
      disposed = true;
    },
  };
}
