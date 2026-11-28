/** 튜토리얼의 연습 한 판과 퀴즈. 화면과 무관한 자료라 테스트로 정답을 확인한다. */
import { parseCards, type Card } from "../shared/cards.ts";

export interface Choice {
  label: string;
  /** true면 다음 단계로 넘어갈 수 있다 */
  ok: boolean;
  feedback: string;
}

export interface Table {
  hole: Card[];
  board: Card[];
  pot: number;
}

export type Step =
  | { kind: "info"; title: string; lines: string[]; example?: { label: string; cards: Card[] }[] }
  | { kind: "ranks"; title: string; lines: string[] }
  /** 블랙잭 연습. dealer는 앞면 카드만. askTotal이면 점수를 묻는 문제라 합계를 숨긴다 */
  | { kind: "blackjack"; title: string; player: Card[]; dealer?: Card[]; askTotal?: boolean; situation: string; question: string; choices: Choice[] }
  | { kind: "practice"; title: string; table: Table; situation: string; question: string; choices: Choice[] }
  | { kind: "quiz"; title: string; board: Card[]; hands: { label: string; cards: Card[] }[]; answer: number; why: string };

/** 퀴즈에서 "무승부" 정답 */
export const TIE = -1;

export const HERO = parseCards("As Ks");
export const VILLAIN = parseCards("Qh Jh");
export const BOARD = parseCards("Qs 7s 2d 9h 4s");

const at = (cards: number, pot: number): Table => ({ hole: HERO, board: BOARD.slice(0, cards), pot });

export const STEPS: readonly Step[] = [
  {
    kind: "info",
    title: "텍사스 홀덤이란?",
    lines: [
      "각자 카드 2장(내 패)을 받고, 가운데에 모두가 함께 쓰는 공개 카드가 최대 5장 깔립니다.",
      "이 7장 중 가장 좋은 5장으로 겨룹니다.",
      "이기는 방법은 두 가지입니다. 마지막까지 가서 더 좋은 패를 보여주거나, 베팅으로 상대를 모두 포기(폴드)시키면 됩니다.",
    ],
    example: [
      { label: "내 패 (나만 봄)", cards: HERO },
      { label: "공개 카드 (모두 함께 씀)", cards: BOARD },
    ],
  },
  {
    kind: "ranks",
    title: "족보 익히기",
    lines: ["위에 있을수록 강합니다. 게임 중에는 위쪽의 [족보] 버튼으로 언제든 다시 볼 수 있고, 지금 내 패가 표시됩니다."],
  },
  {
    kind: "info",
    title: "블라인드와 차례",
    lines: [
      "D 표시는 딜러 버튼입니다. 한 판이 끝날 때마다 시계 방향으로 옮겨 갑니다.",
      "버튼 다음 두 사람은 카드를 보기 전에 스몰 블라인드와 빅 블라인드를 의무로 냅니다. 예를 들어 10/20 테이블이면 10과 20입니다.",
      "차례마다 제한 시간이 있습니다. 시간이 지나면 타임뱅크를 쓰고, 그마저 다 쓰면 체크할 수 있을 때는 체크, 아니면 폴드됩니다.",
    ],
  },
  {
    kind: "info",
    title: "할 수 있는 행동",
    lines: [
      "폴드: 이번 판을 포기합니다. 이미 낸 칩은 돌려받지 못합니다.",
      "체크: 낼 칩이 없을 때 그냥 차례를 넘깁니다.",
      "콜: 앞사람이 건 만큼 맞춰 냅니다.",
      "벳 · 레이즈: 처음 거는 것이 벳, 이미 건 금액보다 올리는 것이 레이즈입니다.",
      "올인: 가진 칩을 모두 겁니다.",
    ],
  },
  {
    kind: "practice",
    title: "연습 1 · 프리플랍",
    table: at(0, 30),
    situation: "공개 카드가 깔리기 전입니다. A와 K, 게다가 같은 무늬라 시작 패 중에서도 아주 강합니다. 콜하려면 20이 필요합니다.",
    question: "어떻게 할까요?",
    choices: [
      { label: "폴드", ok: false, feedback: "이렇게 좋은 시작 패를 버리기는 아깝습니다. 다시 골라 보세요." },
      { label: "콜 20", ok: false, feedback: "틀린 행동은 아니지만, 강한 패는 팟을 키우는 편이 좋습니다. 레이즈를 골라 보세요." },
      { label: "레이즈 60", ok: true, feedback: "좋습니다! 강한 패로 먼저 압박합니다. 상대가 콜해서 팟은 120이 됐습니다." },
    ],
  },
  {
    kind: "practice",
    title: "연습 2 · 플랍",
    table: at(3, 160),
    situation: "공개 카드 3장이 깔렸습니다(플랍). 스페이드가 4장이라 1장만 더 오면 플러시입니다. 상대가 40을 걸었습니다.",
    question: "어떻게 할까요?",
    choices: [
      { label: "폴드", ok: false, feedback: "남은 카드는 2장이고, 스페이드가 올 확률이 약 35%나 됩니다. 40을 내고 볼 만합니다." },
      {
        label: "콜 40",
        ok: true,
        feedback: "좋습니다. 콜하면 팟이 200이 되고 그중 내 40은 20%입니다. 이 '필요 승률'보다 이길 가능성이 높으면 콜할 만합니다. 게임 중에는 콜 버튼에 표시됩니다.",
      },
    ],
  },
  {
    kind: "practice",
    title: "연습 3 · 턴",
    table: at(4, 200),
    situation: "네 번째 카드(턴)는 하트 9입니다. 아직 완성되지 않았습니다. 이번에는 상대가 체크했습니다.",
    question: "어떻게 할까요?",
    choices: [
      { label: "폴드", ok: false, feedback: "낼 칩이 없을 때는 폴드할 이유가 없습니다. 체크하면 공짜로 다음 카드를 봅니다." },
      { label: "체크", ok: true, feedback: "좋습니다. 돈을 더 내지 않고 마지막 카드를 봅니다." },
    ],
  },
  {
    kind: "practice",
    title: "연습 4 · 리버",
    table: at(5, 300),
    situation: "마지막 카드(리버)는 스페이드 4! A가 가장 높은 플러시가 완성됐습니다. 이 공개 카드에서 나올 수 있는 가장 강한 패입니다. 상대가 100을 걸었습니다.",
    question: "어떻게 할까요?",
    choices: [
      { label: "폴드", ok: false, feedback: "절대 질 수 없는 패입니다! 다시 골라 보세요." },
      { label: "콜 100", ok: false, feedback: "이기기는 하지만, 질 수 없는 패라면 더 받아낼 수 있습니다." },
      { label: "레이즈 300", ok: true, feedback: "완벽합니다! 상대가 콜했습니다. 상대의 패는 Q 원페어라 팟 900을 가져옵니다." },
    ],
  },
  {
    kind: "quiz",
    title: "퀴즈 1 · 누가 이길까요?",
    board: parseCards("Kd 8c 5h 2s 3d"),
    hands: [
      { label: "민수", cards: parseCards("Ah Kc") },
      { label: "지영", cards: parseCards("Ks Qs") },
    ],
    answer: 0,
    why: "둘 다 K 원페어입니다. 족보가 같으면 남은 카드(키커)를 높은 것부터 비교합니다. 민수의 A가 지영의 Q보다 높습니다.",
  },
  {
    kind: "quiz",
    title: "퀴즈 2 · 누가 이길까요?",
    board: parseCards("8h 9h Tc 2h Ks"),
    hands: [
      { label: "민수", cards: parseCards("Js Qd") },
      { label: "지영", cards: parseCards("Ah 3h") },
    ],
    answer: 1,
    why: "민수는 스트레이트, 지영은 하트 5장으로 플러시입니다. 플러시가 더 강합니다.",
  },
  {
    kind: "quiz",
    title: "퀴즈 3 · 누가 이길까요?",
    board: parseCards("As Kd Qc Jh Ts"),
    hands: [
      { label: "민수", cards: parseCards("2c 3c") },
      { label: "지영", cards: parseCards("4d 4h") },
    ],
    answer: TIE,
    why: "공개 카드 5장이 이미 가장 높은 스트레이트입니다. 둘 다 이 5장을 쓰므로 팟을 나눕니다.",
  },
  {
    kind: "info",
    title: "준비 끝!",
    lines: [
      "AI 대전: 혼자서 바로 연습할 수 있습니다. 처음에는 '쉬움'과 10/20을 추천합니다.",
      "방 게임: 방을 만들거나 들어가서 친구와 겨룹니다. 다른 방을 관전할 수도 있습니다.",
      "알바: 칩이 부족하면 청소를 해서 벌 수 있습니다. 횟수 제한은 없습니다.",
      "블랙잭: 로비의 블랙잭 탭에서 딜러와 1:1로 겨룹니다. 홀덤과는 다른 게임입니다.",
    ],
  },
];
