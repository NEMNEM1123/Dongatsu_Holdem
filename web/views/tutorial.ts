/** 튜토리얼. 서버나 칩 없이 브라우저에서만 진행한다. */
import { handValue } from "../../shared/blackjack.ts";
import type { Card } from "../../shared/cards.ts";
import { handName, scoreHand } from "../../shared/evaluator.ts";
import { go, type View } from "../app.ts";
import { BLACKJACK_STEPS } from "../blackjack-tutorial-data.ts";
import { cardBack, cardEl, deckToggle } from "../cards.ts";
import { chips, h } from "../dom.ts";
import { handRankList } from "../hand-guide.ts";
import { STEPS, TIE, type Step } from "../tutorial-data.ts";


const cardRow = (cards: Card[]) => h("div", { class: "tut-cards" }, cards.map((c) => cardEl(c)));
const group = (label: string, cards: HTMLElement) => h("div", { class: "tut-group" }, h("span", { class: "label", text: label }), cards);

/** #/tutorial 은 홀덤, #/tutorial/blackjack 은 블랙잭 */
export const tutorialView: View = (root, param) => {
  const blackjack = param === "blackjack";
  const steps = blackjack ? BLACKJACK_STEPS : STEPS;
  const menu = blackjack ? "/game/blackjack" : "/game/holdem";
  let index = 0;
  /** 이번 단계에서 고른 답 */
  let picked: number | null = null;

  const move = (to: number) => {
    index = to;
    picked = null;
    render();
    window.scrollTo(0, 0);
  };

  const finish = () => {
    go(menu);
  };

  /** 고른 답이 맞아 다음으로 넘어갈 수 있는지 */
  const passed = (step: Step): boolean => {
    if (step.kind === "practice" || step.kind === "blackjack") return picked !== null && step.choices[picked]!.ok;
    if (step.kind === "quiz") return picked === step.answer;
    return true;
  };

  const choiceButton = (text: string, value: number, correct: boolean) =>
    h("button", {
      type: "button",
      class: picked === value ? (correct ? "right" : "wrong") : "",
      "aria-pressed": String(picked === value),
      text,
      onclick: () => {
        picked = value;
        render();
      },
    });

  const answers = (step: Extract<Step, { kind: "practice" | "blackjack" }>) => [
    h("h3", { text: step.question }),
    h("div", { class: "tut-choices" }, step.choices.map((c, i) => choiceButton(c.label, i, c.ok))),
    picked === null ? null : h("p", { class: `tut-feedback ${passed(step) ? "right" : "wrong"}`, role: "status", text: step.choices[picked]!.feedback }),
  ];

  const body = (step: Step): (HTMLElement | null)[] => {
    switch (step.kind) {
      case "info":
        return [
          ...step.lines.map((text) => h("p", { text })),
          ...(step.example ?? []).map((e) => group(e.label, cardRow(e.cards))),
        ];
      case "ranks":
        return [...step.lines.map((text) => h("p", { text })), handRankList().element];
      case "practice": {
        const { hole, board, pot } = step.table;
        const slots = Array.from({ length: 5 }, (_, i) => (board[i] === undefined ? h("div", { class: "card slot" }) : cardEl(board[i]!)));
        return [
          h(
            "div",
            { class: "tut-felt" },
            group("상대", h("div", { class: "tut-cards" }, cardBack(), cardBack())),
            h("strong", { class: "num", text: `팟 ${chips(pot)}` }),
            h("div", { class: "tut-cards" }, slots),
            group("내 패", cardRow(hole)),
            h("span", { class: "my-hand" }, "지금 내 족보 ", h("strong", { text: handName(scoreHand([...hole, ...board])) })),
          ),
          h("p", { text: step.situation }),
          ...answers(step),
        ];
      }
      case "blackjack": {
        const { player, dealer, askTotal } = step;
        return [
          h(
            "div",
            { class: "tut-felt" },
            dealer ? group(`딜러 ${handValue(dealer).total} + ?`, h("div", { class: "tut-cards" }, dealer.map((c) => cardEl(c)), cardBack())) : null,
            group(askTotal ? "내 패" : `나 ${handValue(player).total}`, cardRow(player)),
          ),
          h("p", { text: step.situation }),
          ...answers(step),
        ];
      }
      case "quiz": {
        const options = [...step.hands.map((x, i) => ({ value: i, text: `${x.label} 승리` })), { value: TIE, text: "무승부" }];
        const solved = passed(step);
        return [
          h(
            "div",
            { class: "tut-felt" },
            group("공개 카드", cardRow(step.board)),
            h("div", { class: "tut-versus" }, step.hands.map((x) => group(x.label, cardRow(x.cards)))),
          ),
          h("div", { class: "tut-choices" }, options.map((o) => choiceButton(o.text, o.value, o.value === step.answer))),
          picked === null
            ? null
            : h("p", {
                class: `tut-feedback ${solved ? "right" : "wrong"}`,
                role: "status",
                text: solved ? `정답! ${step.why}` : "다시 생각해 보세요. 각자 7장 중 가장 좋은 5장을 찾아보세요.",
              }),
        ];
      }
    }
  };

  function render(): void {
    const step = steps[index]!;
    const last = index === steps.length - 1;
    root.replaceChildren(
      h(
        "main",
        { class: "page tutorial" },
        h("header", { class: "topbar" }, h("button", { class: "ghost", text: "← 뒤로", onclick: () => go(menu) }), h("h1", { class: "logo", text: blackjack ? "블랙잭 배우기" : "튜토리얼" }), h("nav", {}, deckToggle())),
        h("progress", { max: steps.length, value: index + 1, "aria-label": `${steps.length}단계 중 ${index + 1}단계` }),
        h("section", { class: "panel stack" }, h("h2", { text: step.title }), body(step)),
        h(
          "div",
          { class: "tut-nav" },
          h("button", { type: "button", text: "이전", disabled: index === 0, onclick: () => move(index - 1) }),
          h("span", { class: "muted small num", text: `${index + 1} / ${steps.length}` }),
          h("button", {
            type: "button",
            class: "primary",
            text: last ? (blackjack ? "블랙잭 하러 가기" : "게임하러 가기") : "다음",
            disabled: !passed(step),
            onclick: () => (last ? finish() : move(index + 1)),
          }),
        ),
      ),
    );
  }

  render();
};
