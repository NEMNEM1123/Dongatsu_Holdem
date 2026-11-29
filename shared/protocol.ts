/** 클라이언트와 서버가 주고받는 데이터 형태 */
import type { BlackjackMove, BlackjackOutcome } from "./blackjack.ts";
import type { Card } from "./cards.ts";
import type { Action, ActionKind, HandEvent, LegalActions, Pot, Street } from "./engine.ts";

export type TableMode = "ai" | "room";
export type Difficulty = "easy" | "normal" | "hard";

export const DIFFICULTIES: readonly Difficulty[] = ["easy", "normal", "hard"];

export interface BlackjackHandView {
  cards: Card[];
  total: number;
  /** 이 핸드에 건 칩 */
  bet: number;
  /** 서렌더 말고는 판이 끝나야 정해진다 */
  outcome: BlackjackOutcome | null;
  /** 판이 끝났을 때 이 핸드로 돌아온 칩 (건 칩 포함) */
  payout: number;
}

/** 블랙잭 화면에 보내는 내용. 덱과 진행 중인 딜러의 뒷면 카드는 넣지 않는다 */
export interface BlackjackView {
  id: string;
  /** 같은 요청이 두 번 처리되지 않게, 행동할 때 그대로 돌려보낸다 */
  version: number;
  phase: "insurance" | "playing" | "over";
  /** 모든 핸드에 건 칩 (인슈어런스 제외) */
  bet: number;
  hands: BlackjackHandView[];
  /** 지금 차례인 핸드 */
  active: number | null;
  /** 인슈어런스에 건 칩 */
  insurance: number;
  /** 진행 중이면 앞면 한 장뿐 */
  dealer: Card[];
  dealerTotal: number;
  /** 끝난 판에서 잔고로 돌아온 칩 (건 칩·인슈어런스 지급 포함) */
  payout: number;
  /** 지금 할 수 있는 행동 */
  moves: BlackjackMove[];
}

export interface MeInfo {
  id: number;
  nickname: string;
  balance: number;
  isAdmin: boolean;
  minClientVersion: number;
  maintenance: boolean;
  /** 오늘 출석 칩을 아직 안 받음 */
  dailyAvailable: boolean;
  /** 시계 차이 보정용 */
  serverNow: number;
  /** 앉아 있는 테이블 */
  seat: { tableId: string; mode: TableMode; level: number; chips: number } | null;
  /** 참가 중인 원카드 방 */
  oneCard: string | null;
  /** 앉아 있는 블랙잭 테이블 */
  blackjackTable: string | null;
}

// ───────── 블랙잭 테이블 ─────────

export type GameTableMode = "ai" | "room";

export interface BlackjackRoomSummary {
  tableId: string;
  title: string;
  host: string;
  locked: boolean;
  players: number;
}

/** 한 사람에게 보내는 테이블 화면. 덱과 진행 중인 딜러의 뒷면 카드는 넣지 않는다 */
export interface BlackjackTableView {
  tableId: string;
  mode: GameTableMode;
  title: string;
  phase: "betting" | "insurance" | "playing" | "result";
  roundNo: number;
  version: number;
  dealer: Card[];
  dealerHidden: boolean;
  dealerTotal: number;
  seats: {
    name: string;
    isBot: boolean;
    connected: boolean;
    /** 테이블 위 칩. AI는 null */
    stack: number | null;
    /** 모든 핸드에 건 칩 (인슈어런스 제외). 0이면 이번 판에 참여하지 않는다 */
    bet: number;
    hands: BlackjackHandView[];
    /** 이 자리에서 다음에 행동할 핸드 */
    active: number | null;
    /** 인슈어런스에 건 칩. null이면 아직 정하는 중 */
    insurance: number | null;
    /** 끝난 판에서 돌아온 칩 (건 칩·인슈어런스 지급 포함) */
    payout: number;
  }[];
  turn: number | null;
  /** moves는 지금 할 수 있는 행동. 할 것이 없으면 비어 있다 */
  you: { seat: number; stack: number; moves: BlackjackMove[] };
  deadline: number | null;
  serverNow: number;
}

export type BlackjackClientMessage =
  | { t: "bet"; roundNo: number; amount: number }
  | { t: "act"; version: number; move: BlackjackMove }
  | { t: "leave" };

export type BlackjackServerMessage =
  | { t: "state"; view: BlackjackTableView; minClientVersion: number }
  | { t: "error"; message: string }
  | { t: "closed"; reason: CloseReason };

// ───────── 원카드 ─────────

export type OneCardMode = GameTableMode;

export interface OneCardRoomSummary {
  tableId: string;
  title: string;
  host: string;
  stake: number;
  locked: boolean;
  started: boolean;
  players: number;
}

export interface OneCardLog {
  id: number;
  text: string;
}

/** 한 사람에게 보내는 원카드 화면. 다른 사람은 손패 수만 담는다 */
export interface OneCardView {
  tableId: string;
  mode: OneCardMode;
  title: string;
  stake: number;
  /** 1등이 받는 칩 */
  prize: number;
  waiting: boolean;
  canStart: boolean;
  seats: { name: string; isBot: boolean; isHost: boolean; connected: boolean; count: number; out: boolean }[];
  you: { seat: number; hand: Card[]; playable: Card[] };
  table: { top: Card; suit: number | null; attack: number; dir: 1 | -1; turn: number; turnNo: number; deckCount: number } | null;
  /** 손패가 한 장 남아 "원카드" 외치기를 기다리는 자리 */
  callSeat: number | null;
  deadline: number | null;
  log: OneCardLog[];
  /** winnerSeat가 -1이면 AI전에서 파산해 끝난 것 */
  result: { winnerSeat: number; winnerName: string; prize: number } | null;
  serverNow: number;
}

export type OneCardClientMessage =
  | { t: "play"; turnNo: number; card: Card; suit?: number }
  | { t: "draw"; turnNo: number }
  | { t: "call" }
  | { t: "start" }
  | { t: "leave" };

export type OneCardServerMessage =
  | { t: "state"; view: OneCardView; minClientVersion: number }
  | { t: "error"; message: string }
  | { t: "closed"; reason: CloseReason };

// ───────── 기록·리더보드·관리 ─────────

export interface RankRow {
  nickname: string;
  value: number;
}

export interface Leaderboard {
  computedAt: number;
  /** 보유 칩 = 잔고 + 테이블 위 칩 */
  chips: RankRow[];
  /** 기간별 순수익 */
  today: RankRow[];
  week: RankRow[];
  all: RankRow[];
}

export interface MyRecords {
  hands: number;
  wins: number;
  bestPot: number;
  bestHand: string | null;
  profit: { today: number; week: number; all: number };
  recent: {
    key: string;
    mode: TableMode;
    level: number;
    net: number;
    potWon: number;
    handName: string | null;
    endedAt: number;
  }[];
}

/** 다시 보기. 행동 순서와 공개된 카드만 담는다 */
export interface HandDetail {
  endedAt: number;
  blinds: { sb: number; bb: number };
  button: number;
  seats: { seat: number; name: string; stack: number }[];
  events: HandEvent[];
}

export const PLAY_GAMES = ["holdem", "blackjack", "onecard"] as const;
export type PlayGame = (typeof PLAY_GAMES)[number];

/** 서버 전체 합계. 시간은 사람 한 명당 더한다 */
export interface PlayStatsInfo {
  /** 집계를 시작한 시각 */
  since: number;
  games: { game: PlayGame; ms: number; turns: number }[];
}

export interface UsageEstimate {
  worker: number;
  durable: number;
}

export interface AdminOverview {
  maintenance: boolean;
  users: number;
  openFeedback: number;
  usage: UsageEstimate;
  tables: { tableId: string; mode: TableMode; level: number; players: string[]; handNo: number }[];
}

/** 개발자 메뉴의 유저 한 줄. 비밀번호 관련 값은 보내지 않는다 */
export interface AdminUser {
  id: number;
  nickname: string;
  balance: number;
  /** 테이블에 앉아 있으면 테이블 위 칩 */
  tableChips: number | null;
  isAdmin: boolean;
  /** 정지된 계정이면 사유(빈 문자열일 수 있음), 아니면 null */
  banReason: string | null;
  hands: number;
  createdAt: number;
}

export const FEEDBACK_CATEGORIES = ["bug", "idea", "etc"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export interface MyFeedback {
  id: number;
  category: FeedbackCategory;
  body: string;
  done: boolean;
  /** 관리자 답변. 없으면 빈 문자열 */
  reply: string;
  createdAt: number;
}

export interface AdminFeedback extends MyFeedback {
  nickname: string;
}

export interface SystemInfo {
  sections: { title: string; rows: [string, string][] }[];
}

// ───────── 방 ─────────

/** 로비의 방 목록 한 줄. 비밀번호는 있는지만 알린다 */
export interface RoomSummary {
  tableId: string;
  title: string;
  host: string;
  level: number;
  locked: boolean;
  started: boolean;
  humans: number;
  bots: number;
  turnSeconds: number;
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
  /** 내 카드이거나 쇼다운에서 공개된 카드(관전자에게는 전부). 그 외에는 항상 null */
  cards: Card[] | null;
}

export interface ResultView {
  winners: { seat: number; amount: number }[];
  hands: { seat: number; name: string; best: Card[] }[];
  /** 팟별 승자 */
  pots: { amount: number; winners: { seat: number; amount: number }[] }[];
}

export interface RoomView {
  title: string;
  locked: boolean;
  /** 방장이 아직 게임을 시작하지 않음 */
  waiting: boolean;
  hostSeat: number | null;
  turnSeconds: number;
  /** 지금 모든 패를 보며 관전하는 인원. 플레이어에게도 알린다 */
  spectators: number;
  /** 아래 셋은 방장에게만 true가 될 수 있다 */
  canStart: boolean;
  canAddBot: boolean;
  canRemoveBot: boolean;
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
  /** 관전자에게는 null. 이때는 seats에 모두의 카드가 담긴다 */
  you: {
    seat: number;
    sittingOut: boolean;
    timebankMs: number;
    /** 이번 판을 시작하며 바이인을 넘어 잔고로 옮겨진 칩 */
    banked: number;
    /** 내 차례일 때만 */
    legal: LegalActions | null;
  } | null;
  actionSeq: number;
  /** baseDeadline이 지나면 타임뱅크를 쓴다 */
  turn: { seat: number; startedAt: number; baseDeadline: number; deadline: number } | null;
  result: ResultView | null;
  nextHandAt: number | null;
  /** 방에서 하는 게임이면 방 정보 */
  room: RoomView | null;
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
  | "banned"
  | "not-seated"
  /** 관전 허가가 없거나 자리가 찬 경우 */
  | "not-watching"
  /** 관전하던 방에 플레이어로 앉음 */
  | "joined";

export interface ChatLine {
  /** 방 안에서 늘어나는 번호 */
  id: number;
  name: string;
  /** 플레이어면 자리 번호, 관전자면 null */
  seat: number | null;
  /** 관전자의 말. 관전자에게만 전달한다 */
  spectator: boolean;
  text: string;
}

export type ClientMessage =
  | { t: "chat"; text: string }
  | { t: "action"; handNo: number; seq: number; action: Action }
  | { t: "leave" }
  | { t: "sitin" }
  | { t: "start" }
  | { t: "addbot" }
  | { t: "removebot" }
  | { t: "emote"; id: number };

export type ServerMessage =
  /** 접속했을 때의 지난 대화. 화면의 대화를 이것으로 갈아 끼운다 */
  | { t: "chatlog"; lines: ChatLine[] }
  | { t: "chat"; line: ChatLine }
  | { t: "state"; view: TableView; events: HandEvent[]; minClientVersion: number }
  | { t: "error"; message: string }
  | { t: "emote"; seat: number; id: number }
  | { t: "closed"; reason: CloseReason };
