/** 서버 전체 플레이 통계 표시 */
import type { PlayGame, PlayStatsInfo } from "../shared/protocol.ts";
import { chips, h } from "./dom.ts";

export const GAME_NAMES: Record<PlayGame, string> = { holdem: "홀덤", blackjack: "블랙잭", onecard: "원카드" };

export function playTime(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (hours) return `${chips(hours)}시간 ${minutes % 60}분`;
  return minutes ? `${minutes}분` : `${Math.floor(ms / 1000)}초`;
}

export function playStatsPanel(stats: PlayStatsInfo): HTMLElement {
  const rows = [
    ...stats.games.map((g) => ({ name: GAME_NAMES[g.game], ms: g.ms, turns: g.turns })),
    {
      name: "합계",
      ms: stats.games.reduce((sum, g) => sum + g.ms, 0),
      turns: stats.games.reduce((sum, g) => sum + g.turns, 0),
    },
  ];
  return h(
    "section",
    { class: "panel stack" },
    h("h2", { text: "서버 전체 플레이" }),
    h(
      "table",
      { class: "play-stats" },
      h("thead", {}, h("tr", {}, h("th", { text: "게임" }), h("th", { text: "플레이 시간" }), h("th", { text: "턴 수" }))),
      h("tbody", {}, rows.map((r) => h("tr", {}, h("th", { text: r.name }), h("td", { class: "num", text: playTime(r.ms) }), h("td", { class: "num", text: chips(r.turns) })))),
    ),
    h("p", {
      class: "muted small",
      text: `${new Date(stats.since).toLocaleDateString("ko-KR")}부터 집계 · 시간은 사람마다 더합니다(4명이 1시간이면 4시간) · AI는 세지 않습니다`,
    }),
  );
}
