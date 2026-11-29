/** 블랙잭 튜토리얼의 설명과 연습. 화면과 무관한 자료라 테스트로 점수와 결과를 확인한다. */
import { parseCards } from "../shared/cards.ts";
import { BLACKJACK } from "../shared/rules.ts";
import type { Step } from "./tutorial-data.ts";

const STOP = BLACKJACK.dealerStandsOn;

export const BLACKJACK_STEPS: readonly Step[] = [
  {
    kind: "info",
    title: "블랙잭이란?",
    lines: [
      "다른 사람이 아니라 딜러 한 명과 겨룹니다.",
      "카드의 합이 21에 더 가까운 쪽이 이깁니다. 21을 넘으면 '버스트'라 바로 집니다.",
      "먼저 칩을 걸고, 나와 딜러가 2장씩 받습니다. 딜러의 한 장은 내 차례가 끝날 때까지 뒤집혀 있습니다.",
    ],
  },
  {
    kind: "info",
    title: "카드 점수",
    lines: [
      "2~10은 숫자 그대로, J · Q · K는 모두 10점입니다.",
      "A는 11점으로 셉니다. 그러다 합이 21을 넘으면 1점으로 바꿔 셉니다. 무늬는 상관없습니다.",
    ],
    example: [
      { label: "K + 7 = 17", cards: parseCards("Ks 7d") },
      { label: "A + 5 = 16 (A를 1로 보면 6)", cards: parseCards("Ah 5c") },
    ],
  },
  {
    kind: "blackjack",
    title: "연습 1 · 점수 세기",
    player: parseCards("As 7h"),
    askTotal: true,
    situation: "A와 7을 받았습니다.",
    question: "지금 내 점수는?",
    choices: [
      { label: "8", ok: false, feedback: "A를 1로 세면 8이지만, 21을 넘지 않을 때는 11로 셉니다." },
      { label: "18", ok: true, feedback: "맞습니다. A를 11로 세어 18입니다." },
      { label: "17", ok: false, feedback: "A는 10점이 아닙니다. 11 또는 1입니다." },
    ],
  },
  {
    kind: "blackjack",
    title: "연습 2 · A가 1이 될 때",
    player: parseCards("As 6d 9c"),
    askTotal: true,
    situation: "A와 6에서 한 장을 더 받았더니 9가 나왔습니다.",
    question: "지금 내 점수는?",
    choices: [
      { label: "26 (버스트)", ok: false, feedback: "A를 11로 두면 26이지만, 넘칠 때는 A를 1로 바꿉니다." },
      { label: "16", ok: true, feedback: "맞습니다. A를 1로 세어 1 + 6 + 9 = 16입니다. 아직 버스트가 아닙니다." },
    ],
  },
  {
    kind: "info",
    title: "할 수 있는 행동",
    lines: [
      "히트: 카드를 한 장 더 받습니다. 21을 넘기 전까지 여러 번 할 수 있습니다.",
      "스탠드: 그만 받고 지금 점수로 승부합니다.",
      "더블: 건 칩을 두 배로 올리고 딱 한 장만 더 받습니다. 처음 2장일 때만 할 수 있고, 추가로 걸 잔고가 있어야 합니다.",
      "점수가 21이 되면 자동으로 멈춥니다. 스플릿 · 서렌더 · 인슈어런스는 다음에서 설명합니다.",
    ],
  },
  {
    kind: "info",
    title: "스플릿 · 서렌더",
    lines: [
      `스플릿: 처음 2장의 숫자가 같으면 두 핸드로 나누고, 같은 금액을 한 번 더 겁니다. 핸드마다 따로 승부하며 최대 ${BLACKJACK.maxHands}핸드까지 나눕니다. 10과 K처럼 점수만 같은 카드는 나눌 수 없습니다.`,
      "A를 나누면 핸드마다 한 장씩만 더 받습니다. 나눈 핸드의 21은 블랙잭이 아니라 보통 승리(1:1)입니다. 나눈 핸드에서도 더블할 수 있습니다.",
      "서렌더: 처음 2장에서 포기하고 건 칩의 절반을 돌려받습니다. 스플릿한 뒤에는 할 수 없습니다.",
    ],
    example: [{ label: "나눌 수 있는 패", cards: parseCards("8s 8h") }],
  },
  {
    kind: "info",
    title: "인슈어런스",
    lines: [
      "딜러의 앞면이 A면 딜러가 블랙잭을 확인하기 전에 인슈어런스를 들지 묻습니다.",
      "건 칩의 절반을 따로 겁니다. 딜러가 블랙잭이면 2:1로 받고, 아니면 잃습니다. 원래 베팅은 그와 상관없이 승부합니다.",
      "내 패가 블랙잭일 때 들면 결과와 상관없이 건 만큼을 법니다(이븐 머니와 같음).",
      "딜러의 뒷면이 10점일 때만 이득이라, 길게 보면 손해인 선택입니다.",
    ],
  },
  {
    kind: "info",
    title: "딜러의 규칙",
    lines: [
      `딜러는 마음대로 고르지 않습니다. ${STOP - 1} 이하면 반드시 더 받고, ${STOP} 이상이면 반드시 멈춥니다.`,
      `A를 11로 세어 ${STOP}이 되는 경우(예: A + 6)에도 멈춥니다.`,
      "그래서 딜러의 앞면 카드를 보고 어떻게 할지 정합니다.",
    ],
  },
  {
    kind: "blackjack",
    title: "연습 3 · 낮은 점수",
    player: parseCards("5s 3d"),
    dealer: parseCards("Tc"),
    situation: "내 점수는 8이고, 딜러의 앞면은 10입니다.",
    question: "어떻게 할까요?",
    choices: [
      { label: "히트", ok: true, feedback: "좋습니다. 8에서는 어떤 카드가 와도 21을 넘지 않으니 더 받습니다." },
      { label: "스탠드", ok: false, feedback: "8로 멈추면 딜러가 버스트할 때만 이깁니다. 한 장 더 받아도 넘칠 일이 없습니다." },
    ],
  },
  {
    kind: "blackjack",
    title: "연습 4 · 높은 점수",
    player: parseCards("Ts 9h"),
    dealer: parseCards("7d"),
    situation: "내 점수는 19이고, 딜러의 앞면은 7입니다.",
    question: "어떻게 할까요?",
    choices: [
      { label: "히트", ok: false, feedback: "19에서 더 받으면 A나 2가 아닌 카드는 모두 버스트입니다." },
      { label: "스탠드", ok: true, feedback: "좋습니다. 19는 강한 점수라 그대로 승부합니다." },
    ],
  },
  {
    kind: "blackjack",
    title: "연습 5 · 더블",
    player: parseCards("6s 5d"),
    dealer: parseCards("6c"),
    situation: "내 점수는 11이고, 딜러의 앞면은 6입니다. 10점짜리 카드가 오면 21이 됩니다.",
    question: "가장 유리한 행동은?",
    choices: [
      { label: "스탠드", ok: false, feedback: "11에서는 한 장 더 받아도 넘치지 않습니다. 멈출 이유가 없습니다." },
      { label: "히트", ok: false, feedback: "틀린 행동은 아니지만, 이렇게 유리할 때는 더 많이 거는 편이 좋습니다. 더블을 골라 보세요." },
      { label: "더블", ok: true, feedback: "좋습니다! 나는 높은 점수가 나오기 쉽고, 딜러의 6은 약한 카드입니다. 그래도 항상 이기는 것은 아닙니다." },
    ],
  },
  {
    kind: "blackjack",
    title: "연습 6 · 딜러가 약할 때",
    player: parseCards("Ts 3h"),
    dealer: parseCards("6d"),
    situation: "내 점수는 13이고, 딜러의 앞면은 6입니다.",
    question: "어떻게 할까요?",
    choices: [
      { label: "히트", ok: false, feedback: "9 이상이 오면 버스트입니다. 딜러가 약할 때는 위험을 딜러에게 넘기는 편이 유리합니다." },
      {
        label: "스탠드",
        ok: true,
        feedback: `좋습니다. 딜러는 ${STOP}이 될 때까지 더 받아야 해서, 앞면이 2~6이면 넘칠 가능성이 비교적 큽니다. 물론 질 때도 있습니다.`,
      },
    ],
  },
  {
    kind: "info",
    title: "승패와 지급",
    lines: [
      "딜러가 버스트하거나 내 점수가 더 높으면 승리: 건 만큼을 더 받습니다. 100을 걸면 +100입니다.",
      "점수가 같으면 무승부: 건 칩을 돌려받습니다.",
      "처음 2장이 A와 10점 카드면 '블랙잭': 3:2로 받아 100을 걸면 +150입니다. 딜러도 블랙잭이면 무승부입니다.",
      "딜러만 블랙잭이면 내가 행동하기 전에 집니다. 그래서 더블이나 스플릿으로 더 건 칩을 딜러 블랙잭에 잃는 일은 없습니다.",
      "내가 먼저 버스트하면 딜러 결과와 상관없이 집니다.",
    ],
    example: [{ label: "블랙잭", cards: parseCards("Ah Ks") }],
  },
  {
    kind: "info",
    title: "준비 끝!",
    lines: [
      `로비의 블랙잭 탭에서 베팅을 고르고 시작합니다. 한 번에 ${BLACKJACK.minBet.toLocaleString("ko-KR")}~${BLACKJACK.maxBet.toLocaleString("ko-KR")}칩을 걸 수 있습니다.`,
      "하다가 나가도 판은 남아 있어 이어서 할 수 있습니다.",
      "연습에서 고른 답은 유리한 선택일 뿐, 결과를 보장하지 않습니다. 처음에는 작은 베팅으로 해 보세요.",
    ],
  },
];
