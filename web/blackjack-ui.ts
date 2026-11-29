/** 혼자 하기와 테이블 화면이 함께 쓰는 블랙잭 표시 */
import { insuranceCost, type BlackjackMove, type BlackjackOutcome } from "../shared/blackjack.ts";
import type { BlackjackHandView } from "../shared/protocol.ts";
import { cardEl } from "./cards.ts";
import { chips, h } from "./dom.ts";

export const RESULT: Record<BlackjackOutcome, string> = { blackjack: "블랙잭!", win: "승리", push: "무승부", lose: "패배", surrender: "서렌더" };

export const netText = (net: number): string => (net > 0 ? `+${chips(net)}` : net < 0 ? chips(net) : "±0");

/** "17점", 끝났으면 "버스트 · 패배" */
export const handText = (hand: BlackjackHandView): string =>
  `${hand.total}점${hand.outcome ? ` · ${hand.total > 21 ? "버스트" : RESULT[hand.outcome]}` : ""}`;

/** 핸드를 나란히 놓는다. 둘 이상이면 핸드마다 점수와 베팅을 적고 차례인 핸드를 표시한다 */
export function handList(hands: BlackjackHandView[], active: number | null): HTMLElement {
  const many = hands.length > 1;
  return h(
    "div",
    { class: `bj-hands ${many ? "many" : ""}` },
    hands.map((hand, i) =>
      h(
        "div",
        { class: `bj-hand ${many && active === i ? "active" : ""} ${hand.outcome === "win" || hand.outcome === "blackjack" ? "won" : ""}` },
        h("div", { class: "bj-cards" }, hand.cards.map((c) => cardEl(c))),
        many ? h("small", { class: "num", text: handText(hand) }) : null,
        many ? h("small", { class: "muted num", text: `베팅 ${chips(hand.bet)}` }) : null,
      ),
    ),
  );
}

/**
 * 행동 버튼. 인슈어런스를 정할 때는 두 개, 그 밖에는 다섯 개를 두고 지금 못 하는 것은 잠근다.
 * moves는 서버가 알려 준 지금 할 수 있는 행동, bet은 처음에 건 칩.
 */
export function moveButtons(options: {
  moves: readonly BlackjackMove[];
  insurance: boolean;
  bet: number;
  busy?: boolean;
  act: (move: BlackjackMove) => void;
}): HTMLElement {
  const button = (move: BlackjackMove, text: string, extra = "") =>
    h("button", {
      type: "button",
      class: `action ${extra}`,
      text,
      disabled: options.busy === true || !options.moves.includes(move),
      onclick: () => options.act(move),
    });
  return h(
    "div",
    { class: "action-row bj-actions" },
    options.insurance
      ? [button("insure", `인슈어런스 ${chips(insuranceCost(options.bet))}`, "primary"), button("decline", "안 함")]
      : [button("hit", "히트", "primary"), button("stand", "스탠드"), button("double", "더블"), button("split", "스플릿"), button("surrender", "서렌더")],
  );
}
