import { rankOf, suitOf, type Card } from "../shared/cards.ts";
import { h, toast } from "./dom.ts";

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
    h("span", { class: "index-suit", text: SUITS[suit] }),
    h("span", { class: "suit", text: SUITS[suit] }),
  );
}

export const cardBack = (extraClass = ""): HTMLElement => h("div", { class: `card back ${extraClass}` });

export const cardText = (card: Card): string => rankLabel(card) + SUITS[suitOf(card)];

const FOUR_COLOR_KEY = "fourColor";

const fourColorOn = (): boolean => localStorage.getItem(FOUR_COLOR_KEY) === "1";

/** 버튼의 켜짐 표시. 무늬 색은 body의 four-color 클래스를 따라 CSS가 바꾼다 */
function paintDeckToggle(button: Element): void {
  const on = fourColorOn();
  button.setAttribute("aria-pressed", String(on));
  button.querySelector(".state")!.textContent = on ? "ON" : "OFF";
}

export function applyDeckSetting(): void {
  document.body.classList.toggle("four-color", fourColorOn());
  document.querySelectorAll(".deck-toggle").forEach(paintDeckToggle);
}

/** 지금 어떤 색으로 보이는지 버튼에서 바로 알 수 있는 4색 덱 전환 버튼 */
export function deckToggle(): HTMLButtonElement {
  const button = h(
    "button",
    {
      type: "button",
      class: "deck-toggle",
      "aria-label": "4색 덱",
      onclick: () => {
        localStorage.setItem(FOUR_COLOR_KEY, fourColorOn() ? "0" : "1");
        applyDeckSetting();
        toast(fourColorOn() ? "4색 덱 켜짐 · ◆는 파랑, ♣는 초록" : "4색 덱 꺼짐 · 빨강과 검정 2색");
      },
    },
    h("span", { class: "deck-name", text: "4색 덱" }),
    h("span", { class: "swatch", "aria-hidden": "true" }, SUITS.map((s, i) => h("i", { class: SUIT_CLASS[i]!, text: s }))),
    h("span", { class: "state" }),
  );
  paintDeckToggle(button);
  return button;
}
