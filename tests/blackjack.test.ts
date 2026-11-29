import test from "node:test";
import assert from "node:assert/strict";
import {
  blackjackMoves, blackjackPayout, blackjackStake, dealBlackjack, handValue, isBet, playBlackjack, upgradeBlackjack,
  type BlackjackMove, type BlackjackState,
} from "../shared/blackjack.ts";
import { parseCards } from "../shared/cards.ts";
import { BLACKJACK_STEPS } from "../web/blackjack-tutorial-data.ts";

/** 받는 순서: 나, 딜러, 나, 딜러, 그 뒤는 추가로 뽑는 카드 */
const deal = (cards: string, bet = 100) => dealBlackjack(bet, parseCards(cards));

test("A는 11로 세다가 넘치면 1로 센다", () => {
  assert.deepEqual(handValue(parseCards("As 6d")), { total: 17, soft: true });
  assert.deepEqual(handValue(parseCards("As 6d Tc")), { total: 17, soft: false });
  assert.deepEqual(handValue(parseCards("As Ad Ac 8h")), { total: 21, soft: true });
  assert.equal(handValue(parseCards("Ks Qd Jc")).total, 30);
});

test("처음 두 장이 블랙잭이면 바로 끝난다: 3:2, 서로면 무승부, 딜러만이면 패배", () => {
  const mine = deal("As 9d Kc 7h");
  assert.equal(mine.hands[0]!.outcome, "blackjack");
  assert.equal(blackjackPayout(mine), 250);
  // 딜러 앞면이 A면 인슈어런스를 정한 뒤에 확인한다
  assert.equal(playBlackjack(deal("As Ad Kc Qh"), "decline")!.hands[0]!.outcome, "push");
  const theirs = playBlackjack(deal("9s Ad 9c Kh"), "decline")!;
  assert.equal(theirs.hands[0]!.outcome, "lose");
  assert.equal(playBlackjack(theirs, "double"), null);
});

test("딜러는 17부터 멈춘다 (A를 11로 센 17 포함)", () => {
  const soft = playBlackjack(playBlackjack(deal("Ts Ad 9c 6h 5s"), "decline")!, "stand")!;
  assert.equal(soft.dealer.length, 2);
  assert.equal(soft.hands[0]!.outcome, "win");
  const draws = playBlackjack(deal("Ts 6d 8c Th Ks"), "stand")!;
  assert.equal(draws.dealer.length, 3);
  assert.equal(draws.hands[0]!.outcome, "win");
  assert.equal(blackjackPayout(draws), 200);
});

test("히트로 넘치면 딜러는 뽑지 않고 진다", () => {
  const bust = playBlackjack(deal("Ts 6d 8c Th Ks"), "hit")!;
  assert.equal(bust.hands[0]!.outcome, "lose");
  assert.equal(bust.dealer.length, 2);
  assert.equal(blackjackPayout(bust), 0);
});

test("21이 되면 자동으로 멈춘다", () => {
  const done = playBlackjack(deal("5s Td 6c 7h Ks"), "hit")!;
  assert.equal(done.hands[0]!.outcome, "win");
});

test("더블은 처음 두 장에서만, 한 장 받고 끝난다", () => {
  const start = deal("5s Td 6c 8h 7s 2c");
  const doubled = playBlackjack(start, "double")!;
  assert.equal(doubled.hands[0]!.bet, 200);
  assert.equal(doubled.hands[0]!.cards.length, 3);
  assert.equal(doubled.hands[0]!.outcome, "push");
  assert.equal(blackjackPayout(doubled), 200);
  assert.equal(start.hands[0]!.cards.length, 2, "원본은 바뀌지 않는다");
  const hit = playBlackjack(deal("2s Td 3c 8h 4s 2c"), "hit")!;
  assert.equal(playBlackjack(hit, "double"), null);
});

test("베팅은 범위 안의 10칩 단위", () => {
  assert.ok(isBet(10) && isBet(2000));
  for (const bad of [0, -10, 15, 2010, 10.5, "100", null]) assert.equal(isBet(bad), false);
});

test("튜토리얼: 설명한 점수가 실제 계산과 같고, 문제마다 정답이 하나다", () => {
  const totals: number[] = [];
  for (const step of BLACKJACK_STEPS) {
    if (step.kind !== "blackjack") continue;
    assert.equal(step.choices.filter((c) => c.ok).length, 1, step.title);
    const cards = [...step.player, ...(step.dealer ?? [])];
    assert.equal(new Set(cards).size, cards.length, step.title);
    totals.push(handValue(step.player).total);
  }
  assert.deepEqual(totals, [18, 16, 8, 19, 11, 13]);
});

/** 행동을 차례로 한다. 할 수 없는 행동이 있으면 실패 */
const moves = (state: BlackjackState, ...list: BlackjackMove[]): BlackjackState =>
  list.reduce((s, move) => {
    const next = playBlackjack(s, move);
    assert.ok(next, move);
    return next;
  }, state);

const outcomes = (state: BlackjackState) => state.hands.map((h) => h.outcome);

test("스플릿: 같은 숫자 두 장만 나누고, 핸드마다 따로 정산한다", () => {
  assert.ok(!blackjackMoves(deal("Ts 9d Kc 7h")).includes("split"), "점수만 같으면 나눌 수 없다");
  // 8 두 장, 딜러 19. 첫 핸드 8+T=18, 둘째 8+3=11에서 더블해 T를 받아 21
  const split = moves(deal("8s Td 8c 9h Ts 3d Tc"), "split");
  assert.equal(split.hands.length, 2);
  assert.equal(blackjackStake(split), 200);
  assert.ok(!blackjackMoves(split).includes("surrender"), "나눈 뒤에는 서렌더할 수 없다");
  const done = moves(split, "stand", "double");
  assert.equal(done.phase, "over");
  assert.deepEqual(outcomes(done), ["lose", "win"]);
  assert.equal(blackjackStake(done), 300);
  assert.equal(blackjackPayout(done), 400);
});

test("스플릿: A는 한 장씩만 받고 끝나며, 나눈 21은 블랙잭이 아니다", () => {
  const done = moves(deal("As Td Ac 9h Ks 5d"), "split");
  assert.equal(done.phase, "over");
  assert.deepEqual(outcomes(done), ["win", "lose"]);
  assert.equal(blackjackPayout(done), 200, "21은 1:1");
});

test("스플릿: 네 핸드까지만 나눈다", () => {
  const three = moves(deal("8s Td 8c 7h 8d 2c 8h 3c 4c 5c"), "split", "split", "split");
  assert.equal(three.hands.length, 4);
  assert.ok(!blackjackMoves(three).includes("split"));
});

test("스플릿한 핸드가 모두 넘치면 딜러는 뽑지 않는다", () => {
  const done = moves(deal("8s Td 8c 6h 7s 7d Tc Th Ks"), "split", "hit", "hit");
  assert.equal(done.phase, "over");
  assert.equal(done.dealer.length, 2);
  assert.equal(blackjackPayout(done), 0);
});

test("서렌더: 처음 두 장에서 절반을 돌려받고, 딜러는 뽑지 않는다", () => {
  const done = moves(deal("Ts Td 6c 6h Ks"), "surrender");
  assert.deepEqual(outcomes(done), ["surrender"]);
  assert.equal(done.dealer.length, 2);
  assert.equal(blackjackPayout(done), 50);
  assert.equal(playBlackjack(moves(deal("2s Td 3c 8h 4s"), "hit"), "surrender"), null);
});

test("인슈어런스: 딜러 앞면이 A일 때만, 절반을 걸고 2:1", () => {
  const start = deal("Ts Ad 8c Kh");
  assert.equal(start.phase, "insurance");
  assert.deepEqual(blackjackMoves(start), ["insure", "decline"]);
  assert.deepEqual(blackjackMoves(start, 40), ["decline"], "잔고가 모자라면 들 수 없다");
  assert.equal(playBlackjack(start, "hit"), null);

  const hit = moves(start, "insure");
  assert.equal(hit.phase, "over");
  assert.equal(blackjackStake(hit), 150);
  assert.equal(blackjackPayout(hit), 150, "원래 베팅은 지고 인슈어런스 50이 150이 된다");

  const miss = moves(deal("Ts Ad 8c 6h"), "insure");
  assert.equal(miss.phase, "playing");
  assert.equal(playBlackjack(miss, "insure"), null);
  assert.equal(blackjackPayout(moves(miss, "stand")), 200);

  assert.equal(deal("Ts Kd 8c 6h").phase, "playing", "앞면이 10이면 묻지 않는다");
});

test("내 블랙잭에 인슈어런스를 들면 딜러가 무엇이든 건 만큼을 번다", () => {
  for (const cards of ["As Ad Kc Qh", "As Ad Kc 7h"]) {
    const done = moves(deal(cards), "insure");
    assert.equal(blackjackPayout(done) - blackjackStake(done), 100, cards);
  }
});

test("스플릿이 없던 때 저장한 판도 이어서 할 수 있다", () => {
  const saved = { bet: 200, player: parseCards("Ts 8d"), dealer: parseCards("9c 7h"), deck: parseCards("2s"), outcome: null, lastAt: 5 };
  const state = upgradeBlackjack(saved as unknown as BlackjackState & { lastAt: number });
  assert.equal(state.phase, "playing");
  assert.equal(state.lastAt, 5);
  assert.equal(blackjackStake(state), 200);
  const done = moves(state, "stand");
  assert.equal(done.hands[0]!.outcome, "push", "8+T=18, 딜러 9+7+2=18");
  assert.equal(upgradeBlackjack(done), done);
});
