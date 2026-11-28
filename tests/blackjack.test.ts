import test from "node:test";
import assert from "node:assert/strict";
import { blackjackPayout, dealBlackjack, handValue, isBet, playBlackjack } from "../shared/blackjack.ts";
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
  assert.equal(mine.outcome, "blackjack");
  assert.equal(blackjackPayout(mine), 250);
  assert.equal(deal("As Ad Kc Qh").outcome, "push");
  const theirs = deal("9s Ad 9c Kh");
  assert.equal(theirs.outcome, "lose");
  assert.equal(playBlackjack(theirs, "double"), null);
});

test("딜러는 17부터 멈춘다 (A를 11로 센 17 포함)", () => {
  const soft = playBlackjack(deal("Ts Ad 9c 6h 5s"), "stand")!;
  assert.equal(soft.dealer.length, 2);
  assert.equal(soft.outcome, "win");
  const draws = playBlackjack(deal("Ts 6d 8c Th Ks"), "stand")!;
  assert.equal(draws.dealer.length, 3);
  assert.equal(draws.outcome, "win");
  assert.equal(blackjackPayout(draws), 200);
});

test("히트로 넘치면 딜러는 뽑지 않고 진다", () => {
  const bust = playBlackjack(deal("Ts 6d 8c Th Ks"), "hit")!;
  assert.equal(bust.outcome, "lose");
  assert.equal(bust.dealer.length, 2);
  assert.equal(blackjackPayout(bust), 0);
});

test("21이 되면 자동으로 멈춘다", () => {
  const done = playBlackjack(deal("5s Td 6c 7h Ks"), "hit")!;
  assert.equal(done.outcome, "win");
});

test("더블은 처음 두 장에서만, 한 장 받고 끝난다", () => {
  const start = deal("5s Td 6c 8h 7s 2c");
  const doubled = playBlackjack(start, "double")!;
  assert.equal(doubled.bet, 200);
  assert.equal(doubled.player.length, 3);
  assert.equal(doubled.outcome, "push");
  assert.equal(blackjackPayout(doubled), 200);
  assert.equal(start.player.length, 2, "원본은 바뀌지 않는다");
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
