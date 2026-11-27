/** 클라이언트와 서버가 주고받는 데이터 형태 */
import type { Card } from "./cards.ts";
import type { Action, ActionKind, HandEvent, LegalActions, Pot, Street } from "./engine.ts";

export type TableMode = "ai" | "match";
export type Difficulty = "easy" | "normal" | "hard";

export const DIFFICULTIES: readonly Difficulty[] = ["easy", "normal", "hard"];

export interface MeInfo {
  id: number;
  nickname: string;
  balance: number;
  isAdmin: boolean;
  minClientVersion: number;
  /** 앉아 있는 테이블 */
  seat: { tableId: string; mode: TableMode; level: number; chips: number } | null;
}

// ───────── 테이블 ─────────

export type SeatStatus = "waiting" | "playing" | "folded" | "allin" | "sitout";

export interface SeatView {
  seat: number;
  name: string;
  isBot: boolean;
  stack: number;
  /** 이번 라운드에 낸 칩 */
  bet: number;
  status: SeatStatus;
  connected: boolean;
  lastAction: { action: ActionKind; to: number } | null;
  /** 이번 핸드에서 카드를 받았고 아직 폴드하지 않음 */
  hasCards: boolean;
  /** 내 카드이거나 쇼다운에서 공개된 카드. 그 외에는 항상 null */
  cards: Card[] | null;
}

export interface ResultView {
  winners: { seat: number; amount: number }[];
  hands: { seat: number; name: string; best: Card[] }[];
  /** 팟별 승자 */
  pots: { amount: number; winners: { seat: number; amount: number }[] }[];
}

export interface TableView {
  tableId: string;
  mode: TableMode;
  level: number;
  handNo: number;
  street: Street | "waiting";
  board: Card[];
  pots: Pot[];
  potTotal: number;
  button: number | null;
  seats: SeatView[];
  you: {
    seat: number;
    sittingOut: boolean;
    timebankMs: number;
    /** 내 차례일 때만 */
    legal: LegalActions | null;
  };
  actionSeq: number;
  /** baseDeadline이 지나면 타임뱅크를 쓴다 */
  turn: { seat: number; startedAt: number; baseDeadline: number; deadline: number } | null;
  result: ResultView | null;
  nextHandAt: number | null;
  /** 이 시각 이후 "AI로 빈자리 채우기" 가능. 해당 없으면 null */
  fillBotsAt: number | null;
  /** 시계 차이 보정용 */
  serverNow: number;
}

export type CloseReason =
  | "left"
  | "disconnected"
  | "sitout"
  | "busted"
  | "closed"
  | "maintenance"
  | "not-seated";

export type ClientMessage =
  | { t: "action"; handNo: number; seq: number; action: Action }
  | { t: "leave" }
  | { t: "sitin" }
  | { t: "fillbots" }
  | { t: "emote"; id: number };

export type ServerMessage =
  | { t: "state"; view: TableView; events: HandEvent[]; minClientVersion: number }
  | { t: "error"; message: string }
  | { t: "emote"; seat: number; id: number }
  | { t: "closed"; reason: CloseReason };

// ───────── 매칭 대기열 ─────────

export type QueueClientMessage = { t: "fillbots" };

export type QueueServerMessage =
  | { t: "queued"; since: number; waiting: number; serverNow: number }
  | { t: "matched"; tableId: string }
  | { t: "error"; message: string };
