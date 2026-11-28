import type { HandEvent, Street } from "../../shared/engine.ts";
import type { HandDetail, Leaderboard, MyRecords, PlayStatsInfo, RankRow } from "../../shared/protocol.ts";
import { api } from "../api.ts";
import { go, type View } from "../app.ts";
import { cardEl } from "../cards.ts";
import { chips, h, toast } from "../dom.ts";
import { blindText } from "./lobby.ts";
import { playStatsPanel } from "../play-stats.ts";

const STREETS: Record<Street, string> = { preflop: "프리플랍", flop: "플랍", turn: "턴", river: "리버", complete: "종료" };

export const signed = (n: number): string => (n > 0 ? `+${chips(n)}` : chips(n));

export function rankList(rows: RankRow[], format: (n: number) => string = chips): HTMLElement {
  if (!rows.length) return h("p", { class: "muted", text: "아직 기록이 없습니다." });
  return h(
    "ol",
    { class: "ranks" },
    rows.map((r, i) =>
      h("li", {}, h("span", { class: "muted num", text: String(i + 1) }), h("span", { text: r.nickname }), h("strong", { class: "num", text: format(r.value) })),
    ),
  );
}

const time = (t: number) =>
  new Date(t).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function replay(detail: HandDetail): HTMLElement {
  const name = (seat: number) => detail.seats.find((s) => s.seat === seat)?.name ?? `${seat}번`;
  const line = (...parts: (string | Node)[]) => h("li", {}, ...parts);
  const cards = (list: number[]) => h("span", { class: "mini-cards" }, list.map((c) => cardEl(c, "mini")));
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
        return [h("li", { class: "street" }, STREETS[e.street], cards(e.cards))];
      case "refund":
        return [line(`${name(e.seat)} · 콜 받지 않은 ${chips(e.amount)} 반환`)];
      case "showdown":
        return [h("li", { class: "street", text: "쇼다운" }), ...e.reveals.map((r) => line(`${name(r.seat)} · ${r.name}`, cards(r.cards)))];
      case "pot":
        return [
          h("li", { class: "win", text: `${e.index === 0 ? "메인 팟" : `사이드 팟 ${e.index}`} ${chips(e.amount)} → ${e.winners.map((w) => `${name(w.seat)} ${chips(w.amount)}`).join(", ")}` }),
        ];
    }
  };
  return h(
    "div",
    { class: "stack" },
    h("p", { class: "muted small", text: detail.seats.map((s) => `${s.name}${s.seat === detail.button ? "(D)" : ""} ${chips(s.stack)}`).join(" · ") }),
    h("ul", { class: "replay" }, h("li", { class: "street", text: STREETS.preflop }), detail.events.flatMap(describe)),
    h("p", { class: "muted small", text: "공개되지 않은 카드는 저장하지 않습니다." }),
  );
}

export const recordsView: View = async (root) => {
  const [board, mine, stats] = await Promise.all([api<Leaderboard>("leaderboard"), api<MyRecords>("records"), api<PlayStatsInfo>("stats")]);
  let tab: "board" | "mine" | "server" = "board";
  let period: "chips" | "today" | "week" | "all" = "chips";
  const open = new Map<string, HandDetail>();
  let expanded: string | null = null;

  const tabs = <T extends string>(options: [T, string][], current: T, pick: (v: T) => void) =>
    h(
      "div",
      { class: "segmented" },
      options.map(([value, text]) =>
        h("button", { class: value === current ? "selected" : "", "aria-pressed": String(value === current), text, onclick: () => (pick(value), render()) }),
      ),
    );

  const stat = (label: string, value: string) =>
    h("div", { class: "stat" }, h("span", { class: "label", text: label }), h("strong", { class: "num", text: value }));

  const boardPanel = () =>
    h(
      "section",
      { class: "panel stack" },
      tabs([["chips", "보유 칩"], ["today", "오늘 수익"], ["week", "이번 주"], ["all", "전체"]], period, (v) => (period = v)),
      rankList(board[period], period === "chips" ? chips : signed),
      h("p", { class: "muted small", text: board.computedAt ? `${time(board.computedAt)} 기준 · 1분마다 갱신` : "잠시 후 집계됩니다." }),
    );

  const toggle = async (key: string) => {
    if (expanded === key) expanded = null;
    else {
      try {
        if (!open.has(key)) open.set(key, await api<HandDetail>(`hand?key=${encodeURIComponent(key)}`));
        expanded = key;
      } catch (error) {
        toast((error as Error).message);
      }
    }
    render();
  };

  const minePanel = () => [
    h(
      "section",
      { class: "panel stats" },
      stat("플레이한 핸드", chips(mine.hands)),
      stat("승률", mine.hands ? `${Math.round((mine.wins / mine.hands) * 100)}%` : "-"),
      stat("최고 팟", chips(mine.bestPot)),
      stat("최고 족보", mine.bestHand ?? "-"),
      stat("오늘 수익", signed(mine.profit.today)),
      stat("이번 주", signed(mine.profit.week)),
      stat("전체", signed(mine.profit.all)),
    ),
    h(
      "section",
      { class: "panel stack" },
      h("h2", { text: "최근 핸드" }),
      mine.recent.length === 0 && h("p", { class: "muted", text: "아직 플레이한 핸드가 없습니다." }),
      mine.recent.map((r) =>
        h(
          "div",
          { class: "hand-row" },
          h(
            "button",
            { "aria-expanded": String(expanded === r.key), onclick: () => void toggle(r.key) },
            h("span", { class: "muted small", text: `${time(r.endedAt)} · ${r.mode === "ai" ? "AI" : "방"} ${blindText(r.level)}` }),
            h("span", { class: "small", text: r.handName ?? "" }),
            h("strong", { class: "num", text: signed(r.net) }),
          ),
          expanded === r.key && replay(open.get(r.key)!),
        ),
      ),
    ),
  ];

  const render = () => {
    root.replaceChildren(
      h(
        "main",
        { class: "page" },
        h("header", { class: "topbar" }, h("button", { class: "ghost", text: "← 로비", onclick: () => go("/") }), h("h1", { class: "logo", text: "기록" }), h("span")),
        tabs([["board", "리더보드"], ["mine", "내 기록"], ["server", "서버 통계"]], tab, (v) => (tab = v)),
        tab === "board" ? boardPanel() : tab === "mine" ? minePanel() : playStatsPanel(stats),
      ),
    );
  };
  render();
};
