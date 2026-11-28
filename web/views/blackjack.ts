/**
 * 블랙잭. 카드와 칩 계산은 전부 서버가 하고, 화면은 받은 값만 그린다.
 * 로비가 다시 그려져도 상태가 유지되도록 같은 요소를 계속 쓴다.
 */
import type { BlackjackMove, BlackjackOutcome } from "../../shared/blackjack.ts";
import type { BlackjackView } from "../../shared/protocol.ts";
import { BLACKJACK } from "../../shared/rules.ts";
import { api } from "../api.ts";
import { cardBack, cardEl } from "../cards.ts";
import { chips, h, toast } from "../dom.ts";
import { play } from "../sound.ts";

const BET_KEY = "blackjackBet";
const BET_CHOICES = [10, 100, 500, BLACKJACK.maxBet];

const RESULT: Record<BlackjackOutcome, string> = { blackjack: "블랙잭!", win: "승리", push: "무승부", lose: "패배" };

function resultText(game: BlackjackView): string {
  const net = game.payout - game.bet;
  const money = net > 0 ? ` +${chips(net)}` : net < 0 ? ` ${chips(net)}` : " (건 칩 반환)";
  return `${game.playerTotal > 21 ? "버스트 · " : ""}${RESULT[game.outcome!]}${money}`;
}

export function createBlackjackPanel(context: { balance: () => number; changed: () => Promise<void> }) {
  const element = h("section", { class: "panel stack bj" });
  let game: BlackjackView | null = null;
  let bet = Number(localStorage.getItem(BET_KEY)) || BET_CHOICES[1]!;
  /** 요청 중에는 버튼을 잠근다 */
  let busy = false;
  let disposed = false;

  const side = (label: string, cards: HTMLElement[]) => [h("span", { class: "label", text: label }), h("div", { class: "bj-cards" }, cards)];

  const felt = () => {
    const playing = game !== null && game.outcome === null;
    return h(
      "div",
      { class: "bj-felt" },
      side(
        game ? `딜러 ${game.dealerTotal}${playing ? " + ?" : ""}` : "딜러",
        game ? [...game.dealer.map((c) => cardEl(c)), ...(playing ? [cardBack()] : [])] : [cardBack(), cardBack()],
      ),
      h("p", {
        class: `bj-result ${game?.outcome ? "done" : ""}`,
        role: "status",
        text: !game ? "21에 더 가까운 쪽이 이깁니다" : game.outcome ? resultText(game) : `베팅 ${chips(game.bet)}`,
      }),
      side(game ? `나 ${game.playerTotal}` : "나", game ? game.player.map((c) => cardEl(c)) : [cardBack(), cardBack()]),
    );
  };

  const moveButtons = () => {
    const button = (move: BlackjackMove, text: string, disabled = false, extra = "") =>
      h("button", { type: "button", class: `action ${extra}`, text, disabled: busy || disabled, onclick: () => void act(move) });
    return h(
      "div",
      { class: "action-row" },
      button("hit", "히트", false, "primary"),
      button("stand", "스탠드"),
      button("double", "더블", !game!.canDouble),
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
    const playing = game !== null && game.outcome === null;
    element.replaceChildren(
      felt(),
      ...(playing ? [moveButtons()] : betControls()),
      h("p", { class: "muted small", text: `블랙잭 3:2 · 딜러는 ${BLACKJACK.dealerStandsOn}부터 멈춤 · 스플릿 없음` }),
    );
  };

  /** 진행 중이던 판을 이어 받는다. 방금 끝난 판의 결과는 화면에 남겨 둔다 */
  const refresh = async () => {
    if (busy) return;
    try {
      const saved = (await api<{ game: BlackjackView | null }>("blackjack")).game;
      if (disposed || busy) return;
      if (saved || game?.outcome === null) game = saved;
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
      play(game.outcome === "win" || game.outcome === "blackjack" ? "win" : "deal");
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
