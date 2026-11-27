/** 테이블에서 일어난 일을 글로 남기는 패널. 접속해 있는 동안 받은 것만 보여준다. */
import type { HandEvent } from "../shared/engine.ts";
import type { TableView } from "../shared/protocol.ts";
import { cardEl } from "./cards.ts";
import { chips, h } from "./dom.ts";

const MAX_LINES = 80;
const STREET_TEXT: Record<string, string> = { flop: "플랍", turn: "턴", river: "리버" };

export function createHandLog(): { element: HTMLElement; add(view: TableView, events: HandEvent[]): void } {
  const list = h("ul", { class: "replay" });
  const empty = h("p", { class: "muted small", text: "아직 기록이 없습니다. 접속한 뒤의 진행만 보입니다." });
  const element = h("aside", { class: "hand-log", hidden: true, "aria-label": "핸드 진행 기록" }, h("h2", { text: "진행 기록" }), empty, list);
  /** 방금 나간 사람의 이름도 적을 수 있게 지나간 자리 이름을 기억한다 */
  const names = new Map<number, string>();
  let handNo = 0;

  const cards = (shown: number[]) => h("span", { class: "mini-cards" }, shown.map((c) => cardEl(c, "mini")));
  const name = (seat: number) => names.get(seat) ?? `${seat + 1}번 자리`;
  const line = (text: string, className = "", extra?: Node) => h("li", { class: className }, text, extra ?? null);

  const describe = (e: HandEvent): HTMLElement[] => {
    switch (e.type) {
      case "blind":
        return [line(`${name(e.seat)} · ${e.kind === "sb" ? "스몰" : "빅"} 블라인드 ${chips(e.amount)}`)];
      case "action": {
        const text = {
          fold: "폴드",
          check: "체크",
          call: `콜 ${chips(e.amount)}`,
          bet: `벳 ${chips(e.to)}`,
          raise: `레이즈 ${chips(e.to)}까지`,
        }[e.action];
        return [line(`${name(e.seat)} · ${text}${e.allIn && e.action !== "fold" ? " (올인)" : ""}`)];
      }
      case "street":
        return [line(STREET_TEXT[e.street] ?? "", "street", cards(e.cards))];
      case "refund":
        return [line(`${name(e.seat)} · 콜 받지 않은 ${chips(e.amount)} 반환`)];
      case "showdown":
        return e.reveals.map((r) => line(`${name(r.seat)} · ${r.name}`, "", cards(r.cards)));
      case "pot": {
        const winners = e.winners.map((w) => `${name(w.seat)} +${chips(w.amount)}`).join(", ");
        return [line(`${e.index === 0 ? "메인 팟" : `사이드 팟 ${e.index}`} → ${winners}`, "win")];
      }
    }
  };

  return {
    element,
    add(view, events) {
      for (const s of view.seats) names.set(s.seat, s.name);
      if (!events.length) return;
      // 위로 올려 읽는 중이면 따라 내리지 않는다
      const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      if (view.handNo !== handNo) {
        handNo = view.handNo;
        list.append(line(`핸드 #${handNo}`, "hand-start"));
      }
      list.append(...events.flatMap(describe));
      while (list.childElementCount > MAX_LINES) list.firstElementChild!.remove();
      empty.hidden = true;
      if (atBottom) element.scrollTop = element.scrollHeight;
    },
  };
}
