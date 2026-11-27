import { rankOf, suitOf, type Card } from "../shared/cards.ts";
import { h } from "./dom.ts";

// ︎: 이모지가 아닌 글자 모양으로 표시
const SUITS = ["♠︎", "♥︎", "♦︎", "♣︎"];
const SUIT_CLASS = ["spade", "heart", "diamond", "club"];
const SUIT_NAMES = ["스페이드", "하트", "다이아", "클럽"];

export const rankLabel = (card: Card): string => {
  const r = rankOf(card);
  return r === 14 ? "A" : r === 13 ? "K" : r === 12 ? "Q" : r === 11 ? "J" : String(r);
};

export function cardEl(card: Card, extraClass = ""): HTMLElement {
  const suit = suitOf(card);
  return h(
    "div",
    {
      class: `card ${SUIT_CLASS[suit]} ${extraClass}`,
      role: "img",
      "aria-label": `${SUIT_NAMES[suit]} ${rankLabel(card)}`,
    },
    h("span", { class: "rank", text: rankLabel(card) }),
    h("span", { class: "suit", text: SUITS[suit] }),
  );
}

export const cardBack = (extraClass = ""): HTMLElement => h("div", { class: `card back ${extraClass}` });

export const cardText = (card: Card): string => rankLabel(card) + SUITS[suitOf(card)];

const FOUR_COLOR_KEY = "fourColor";

export function applyDeckSetting(): void {
  document.body.classList.toggle("four-color", localStorage.getItem(FOUR_COLOR_KEY) === "1");
}

export function toggleFourColor(): void {
  localStorage.setItem(FOUR_COLOR_KEY, localStorage.getItem(FOUR_COLOR_KEY) === "1" ? "0" : "1");
  applyDeckSetting();
}
