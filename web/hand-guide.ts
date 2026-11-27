/** 족보표. 테이블의 패널과 튜토리얼이 함께 쓴다. */
import { cardEl } from "./cards.ts";
import { h } from "./dom.ts";
import { HAND_RANKS } from "./hand-ranks.ts";

export function handRankList(): { element: HTMLElement; highlight(name: string | null): void } {
  const items = HAND_RANKS.map((r, i) =>
    h(
      "li",
      {},
      h("div", { class: "rank-head" }, h("b", { class: "num", text: String(i + 1) }), h("strong", { text: r.name }), h("span", { class: "mine-mark", text: "지금 내 패" })),
      h("span", { class: "mini-cards" }, r.cards.map((c, j) => cardEl(c, j < r.core ? "mini" : "mini dim"))),
      h("small", { text: r.desc }),
    ),
  );
  return {
    element: h("ol", { class: "rank-guide" }, items),
    highlight(name) {
      items.forEach((li, i) => li.classList.toggle("current", HAND_RANKS[i]!.name === name));
    },
  };
}

/** 테이블에서 열고 닫는 족보 패널 */
export function createHandGuide(): { element: HTMLElement; highlight(name: string | null): void; reveal(): void } {
  const list = handRankList();
  const element = h(
    "aside",
    { class: "hand-log hand-guide", hidden: true, "aria-label": "족보" },
    h("h2", { text: "족보 (위가 강함)" }),
    h("p", { class: "muted small", text: "내 카드 2장과 공개 카드 5장 중 가장 좋은 5장으로 겨룹니다. 흐린 카드는 같은 족보끼리 비교할 때만 씁니다." }),
    list.element,
  );
  return {
    element,
    highlight: list.highlight,
    /** 패널을 열 때 지금 내 족보가 보이는 위치로 옮긴다 */
    reveal() {
      const current = element.querySelector<HTMLElement>("li.current");
      if (current) element.scrollTop = current.offsetTop - element.clientHeight / 2 + current.offsetHeight / 2;
    },
  };
}
