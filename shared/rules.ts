/** 게임 수치는 전부 이 파일에 모은다. */

/** 클라이언트 빌드에 박히는 버전. 서버의 MIN_CLIENT_VERSION보다 낮으면 새로고침을 유도한다. */
export const CLIENT_VERSION = 5;
export const MIN_CLIENT_VERSION = 5;

export const MAX_SEATS = 6;

export const BLIND_LEVELS = [
  { sb: 10, bb: 20 },
  { sb: 50, bb: 100 },
  { sb: 200, bb: 400 },
] as const;

export const BUYIN_MIN_BB = 40;
export const BUYIN_MAX_BB = 100;

export function buyinRange(level: number): { min: number; max: number } {
  const bb = BLIND_LEVELS[level]!.bb;
  return { min: bb * BUYIN_MIN_BB, max: bb * BUYIN_MAX_BB };
}

export const isLevel = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < BLIND_LEVELS.length;

export const TIMING = {
  actionMs: 20_000,
  timebankMaxMs: 30_000,
  /** 핸드를 받을 때마다 타임뱅크 충전량 */
  timebankRechargeMs: 3_000,
  /** 시간 초과가 이만큼 연속되면 자리 비움 */
  timeoutsToSitOut: 2,
  /** 자리 비움 상태로 이 시간이 지나면 테이블에서 내보낸다 */
  sitOutKickMs: 3 * 60_000,
  /** 연결이 끊긴 뒤 자리를 유지하는 시간 */
  disconnectGraceMs: 30_000,
  /** 테이블을 만든 뒤 아무도 접속하지 않으면 정리 */
  firstConnectGraceMs: 30_000,
  botDelayMinMs: 800,
  botDelayMaxMs: 2_500,
  firstHandDelayMs: 2_000,
  /** 다음 핸드까지: 폴드로 끝난 경우 / 쇼다운 */
  nextHandDelayMs: 3_000,
  showdownDelayMs: 7_000,
  emoteCooldownMs: 2_000,
} as const;

export const ROOM = {
  /** 방장이 게임을 시작하는 데 필요한 인원 (AI 포함) */
  minPlayers: 2,
  /** 방장이 넣을 수 있는 AI 수. AI만으로는 방이 가득 차지 않아 사람 자리가 남는다 */
  maxBots: MAX_SEATS - 2,
  botDifficulty: "normal",
  titleMax: 20,
  passwordMin: 4,
  passwordMax: 20,
  /** 목록에 보여주는 방 수 */
  listLimit: 50,
  /** 방 만들 때 고를 수 있는 한 차례 제한 시간(초). 넘기면 타임뱅크를 쓴다 */
  turnSecondsOptions: [10, 15, 20, 30, 60],
  turnSecondsDefault: 20,
  /** 한 방을 동시에 관전할 수 있는 인원 */
  maxSpectators: 20,
  /** 관전 허가를 기억하는 수 (새로고침·재접속용) */
  spectatorPassLimit: 100,
} as const;

/** 알바(청소하기). 횟수 제한 없이 할 수 있다. 칩을 받는 속도는 minMs가 정한다 */
export const JOB = {
  reward: 250,
  /** 닦아야 하는 얼룩 수 */
  stains: 12,
  /** 얼룩 하나를 지우는 데 필요한 문지르기 횟수 */
  scrubsPerStain: 4,
  /** 이보다 빨리 끝냈다는 요청은 서버가 받지 않는다 */
  minMs: 12_000,
  /** 시작하고 이 시간이 지나면 다시 시작해야 한다 */
  expireMs: 10 * 60_000,
} as const;

/** 블랙잭(딜러와 1:1). 블랙잭은 3:2로 지급한다 */
export const BLACKJACK = {
  minBet: 10,
  maxBet: 2_000,
  /** 3:2 지급액이 정수가 되도록 이 단위로만 건다 */
  betStep: 10,
  /** 딜러는 이 값부터 멈춘다 (A를 11로 센 17에서도 멈춤) */
  dealerStandsOn: 17,
  /** 스플릿으로 만들 수 있는 핸드 수 */
  maxHands: 4,
} as const;

/** 블랙잭 테이블(AI 모드·방). 베팅 범위와 딜러 규칙은 BLACKJACK을 따른다 */
export const BLACKJACK_TABLE = {
  /** 방 하나의 사람 수 */
  maxPlayers: 5,
  /** AI 모드의 AI 수 */
  maxBots: 4,
  /** 가지고 앉을 수 있는 칩 */
  buyins: [500, 2_000, 10_000],
  /** 첫 베팅 뒤 다른 사람을 기다리는 시간 */
  betMs: 20_000,
  turnMs: 20_000,
  /** 결과를 보여주는 시간 */
  resultMs: 6_000,
  /** 베팅 시간을 이만큼 연달아 놓치면 내보낸다 */
  missedToKick: 3,
  /** 아무도 걸지 않으면 테이블을 닫는다 */
  idleMs: 5 * 60_000,
  /** AI가 보여주기로 거는 금액. 실제 칩은 움직이지 않는다 */
  botBets: [10, 50, 100, 500],
} as const;

/** 원카드. 한 방에서 한 판을 하고, 참가할 때 칩을 맡긴다 */
export const ONECARD = {
  minPlayers: 2,
  maxPlayers: 4,
  handSize: 7,
  /** 손패가 이만큼 되면 파산 */
  bankruptAt: 20,
  /** 공격 카드가 쌓는 장수 */
  attack: { two: 2, ace: 3, spadeAce: 5, blackJoker: 5, colorJoker: 7 },
  /** "원카드"를 빼앗겼을 때 받는 장수 */
  callPenalty: 1,
  turnMs: 20_000,
  /** 시간 초과가 이만큼 연속되면 탈락 */
  timeoutsToForfeit: 2,
  /** AI가 "원카드"를 외치기까지 걸리는 시간 */
  botCallMinMs: 1_200,
  botCallMaxMs: 3_000,
  logSize: 8,
  /** 고를 수 있는 참가 칩 */
  stakes: [100, 500, 1_000],
  /** AI전에서 이겼을 때 받는 비율(%, 참가 칩 포함). 키는 AI 수. 인원수 배보다 낮게 잡아 AI에게서 칩을 버는 것을 제한한다 */
  aiPayoutPercent: { 1: 180, 2: 260, 3: 340 } as Record<number, number>,
} as const;

export const PLAY_STATS = {
  /** 홀덤: 앞 핸드가 끝나고 이 시간 안에 다음 핸드가 시작되면 사이 시간도 플레이로 센다 */
  handGapMs: TIMING.showdownDelayMs + 2_000,
  /** 혼자 하는 블랙잭: 한 행동을 기다린 시간은 이만큼까지만 센다 (자리를 비운 시간 제외) */
  soloIdleCapMs: 60_000,
} as const;

export const CHIPS = {
  start: 10_000,
  daily: 1_000,
  /** 잔고가 이 값(가장 낮은 바이인)보다 적으면 로비에서 알바를 안내한다 */
  brokeBelow: BLIND_LEVELS[0].bb * BUYIN_MIN_BB,
} as const;

export const AUTH = {
  nicknamePattern: /^[A-Za-z0-9가-힣_]{2,12}$/,
  passwordMin: 6,
  passwordMax: 72,
  /** Cloudflare Workers의 PBKDF2 반복 횟수 상한 */
  pbkdf2Iterations: 100_000,
  sessionMs: 30 * 24 * 60 * 60_000,
  loginMaxFailures: 8,
  loginLockMs: 5 * 60_000,
} as const;

export const BOT = {
  maxInAiMode: 5,
  simulationsNormal: 300,
  simulationsHard: 400,
  names: ["등심", "안심", "치즈", "생선까스", "왕돈까스", "카레", "돈가츠동", "히레", "로스", "미소", "양배추", "단무지"],
} as const;

export const CHAT = {
  maxLength: 100,
  cooldownMs: 1_000,
  /** 다시 접속하거나 새로 들어온 사람에게 보여줄 지난 대화 수. 플레이어와 관전자 대화를 따로 센다 */
  historySize: 30,
} as const;

export const EMOTES = ["👍", "😂", "😮", "😭", "🔥", "🐷"] as const;

export const FEEDBACK = {
  bodyMin: 5,
  bodyMax: 500,
  replyMax: 300,
  /** 한 사람이 하루(한국 시간)에 보낼 수 있는 수 */
  perDay: 5,
  mineLimit: 20,
  adminLimit: 100,
} as const;

export const ADMIN = {
  /** 유저 검색 결과 수 */
  userListLimit: 50,
  banReasonMax: 100,
  /** 삭제한 유저가 다른 사람의 핸드 기록에 남을 때의 이름 */
  deletedName: "삭제된 유저",
} as const;

export const RECORDS = {
  /** 개인별로 보여주는 최근 핸드 수 */
  recentHands: 30,
  /** 핸드 기록 보관 기간 */
  keepHandsMs: 7 * 24 * 60 * 60_000,
  leaderboardSize: 20,
  leaderboardIntervalMs: 60_000,
  /** 날짜 경계는 한국 시간 */
  utcOffsetMs: 9 * 60 * 60_000,
} as const;
