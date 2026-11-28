/** 원카드 화면들이 함께 쓰는 카드 모양과 규칙 설명 */
import type { Card } from "../shared/cards.ts";
import { BLACK_JOKER, COLOR_JOKER, isJoker } from "../shared/onecard.ts";
import { ONECARD } from "../shared/rules.ts";
import { cardEl, cardText } from "./cards.ts";
import { h } from "./dom.ts";

export const SUIT_SYMBOLS = ["♠︎", "♥︎", "♦︎", "♣︎"];
export const SUIT_LABELS = ["스페이드", "하트", "다이아", "클럽"];

const jokerName = (card: Card): string => (card === COLOR_JOKER ? "컬러 조커" : "흑백 조커");

export const oneCardText = (card: Card): string => (isJoker(card) ? jokerName(card) : cardText(card));

export function oneCardEl(card: Card): HTMLElement {
  if (!isJoker(card)) return cardEl(card);
  return h("div", { class: `card joker ${card === BLACK_JOKER ? "black" : "color"}`, role: "img", "aria-label": jokerName(card) });
}

/** 접었다 펼 수 있는 규칙 설명 */
export function oneCardRules(): HTMLDetailsElement {
  const { attack } = ONECARD;
  const rules = [
    `손패 ${ONECARD.handSize}장으로 시작합니다. 먼저 손패를 모두 내면 승리합니다.`,
    "바닥 카드와 무늬나 숫자가 같은 카드를 냅니다. 낼 수 없거나 내기 싫으면 한 장을 받고 차례를 넘깁니다.",
    `공격: 2는 ${attack.two}장, A는 ${attack.ace}장(♠A는 ${attack.spadeAce}장), 흑백 조커는 ${attack.blackJoker}장, 컬러 조커는 ${attack.colorJoker}장.`,
    "공격을 받으면 약하지 않은 공격 카드(무늬나 숫자가 같거나 조커)로 넘겨 장수를 쌓습니다. 조커 공격은 같거나 더 센 조커로만 넘깁니다. 못 넘기면 쌓인 장수를 모두 받습니다.",
    "조커는 아무 때나 낼 수 있고, 공격이 끝난 조커 위에는 아무 카드나 낼 수 있습니다.",
    "7: 무늬를 바꿉니다. J: 다음 사람을 건너뜁니다. Q: 순서를 반대로 (둘이면 한 번 더). K: 한 번 더 냅니다.",
    `${ONECARD.bankruptAt}장 이상이 되면 파산합니다.`,
    `누군가 한 장만 남으면 [원카드!] 버튼이 나옵니다. 본인이 먼저 누르면 안전하고, 다른 사람이 먼저 누르면 ${ONECARD.callPenalty}장을 받습니다. 다음 차례의 행동이 나오면 기회가 끝납니다.`,
    `한 차례는 ${ONECARD.turnMs / 1000}초입니다. 넘기면 자동으로 카드를 받고, 연속 ${ONECARD.timeoutsToForfeit}번 넘기면 탈락합니다. 시작한 뒤에 나가면 참가 칩을 잃습니다.`,
  ];
  return h("details", { class: "panel onecard-rules" }, h("summary", { text: "📖 원카드 규칙" }), h("ul", {}, rules.map((text) => h("li", { text }))));
}
