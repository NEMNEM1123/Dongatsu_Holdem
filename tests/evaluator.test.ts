import test from "node:test";
import assert from "node:assert/strict";
import { cardToString, fullDeck, parseCard, parseCards, secureRandomInt, shuffle } from "../shared/cards.ts";
import { Category, categoryOf, evaluate, handName, scoreHand } from "../shared/evaluator.ts";
import { seeded } from "./helpers.ts";

const score = (s: string) => scoreHand(parseCards(s));
const beats = (a: string, b: string) => assert.ok(score(a) > score(b), `${a} > ${b}`);
const ties = (a: string, b: string) => assert.equal(score(a), score(b), `${a} = ${b}`);
const names = (cards: number[]) => cards.map(cardToString).sort();

test("카드 문자열 변환은 52장 모두 왕복된다", () => {
  for (const c of fullDeck()) assert.equal(parseCard(cardToString(c)), c);
  assert.throws(() => parseCard("1s"));
});

test("셔플은 같은 52장을 섞고 원본을 바꾸지 않는다", () => {
  const deck = fullDeck();
  const mixed = shuffle(deck);
  assert.deepEqual(deck, fullDeck());
  assert.deepEqual(mixed.slice().sort((a, b) => a - b), deck);
  for (let i = 0; i < 1000; i++) assert.ok(secureRandomInt(7) < 7);
});

test("족보 순서", () => {
  const ladder = [
    "As Kd 9h 5c 3s", // 하이카드
    "2s 2d 5h 4c 3s", // 원페어
    "3s 3d 2h 2c 4s", // 투페어
    "2s 2d 2h 4c 3s", // 트리플
    "As 2d 3h 4c 5s", // A로우 스트레이트
    "2s 3s 4s 5s 7s", // 플러시
    "2s 2d 2h 3c 3s", // 풀하우스
    "2s 2d 2h 2c 3s", // 포카드
    "As 2s 3s 4s 5s", // 스트레이트 플러시
    "Ts Js Qs Ks As", // 로열
  ];
  for (let i = 1; i < ladder.length; i++) beats(ladder[i]!, ladder[i - 1]!);
});

test("이름: 로열 스트레이트 플러시", () => {
  assert.equal(handName(score("Ts Js Qs Ks As 2d 3c")), "로열 스트레이트 플러시");
  assert.equal(handName(score("9s Ts Js Qs Ks")), "스트레이트 플러시");
});

test("A-2-3-4-5는 가장 낮은 스트레이트, Q-K-A-2-3은 스트레이트가 아니다", () => {
  beats("2s 3d 4h 5c 6s", "As 2d 3h 4c 5s");
  beats("As 2d 3h 4c 5s", "Ac Ad Ah Kc Qs");
  assert.equal(categoryOf(score("Qs Kd Ah 2c 3s")), Category.HighCard);
  assert.equal(categoryOf(score("As 2d 3h 4c 5s 9d Kc")), Category.Straight);
});

test("키커와 동점", () => {
  beats("As Ad Kh 7c 4s", "Ah Ac Qh Jc Ts"); // 원페어 첫 키커
  beats("As Ad Kh 7c 5s", "Ah Ac Ks 7d 4c"); // 세 번째 키커
  beats("As Ad 3h 3c 4s", "Ks Kd Qh Qc As"); // 투페어: 높은 페어 우선
  beats("As Ad 3h 3c Ks", "Ah Ac 3s 3d Qs"); // 투페어 키커
  beats("9s 9d 9h Ac 2s", "9s 9d 9h Kc Qs"); // 트리플 키커
  beats("3s 3d 3h 2c 2s", "2s 2d 2h Ac As"); // 풀하우스: 트리플 우선
  beats("Qs Qd Qh Qc 3s", "Js Jd Jh Jc As"); // 포카드
  beats("Qs Qd Qh Qc As", "Qs Qd Qh Qc Ks"); // 포카드 키커
  beats("As Js 9s 5s 3s", "Ah Jh 9h 5h 2h"); // 플러시 다섯 번째 카드
  ties("As Js 9s 5s 3s", "Ah Jh 9h 5h 3h");
  ties("As Kd Qh Jc Ts", "Ac Kh Qd Js Th");
  ties("As Ad Kh 7c 4s", "Ah Ac Kd 7d 4c");
});

test("7장: 가장 좋은 5장을 고른다", () => {
  ties("As Ad Ks Kd Qs Qd 2c", "As Ad Ks Kd Qh"); // 세 번째 페어는 키커
  ties("As Ad Ah Ks Kd Kh 2c", "As Ad Ah Ks Kd"); // 트리플 두 개 → 풀하우스
  ties("Ts Js Qd Kh Ac 2s 3s", "Ts Js Qd Kh Ac 4d 5d"); // 보드를 그대로 쓰면 동점
  const e = evaluate(parseCards("2c 9h As 2d 3h 4c 5s"));
  assert.equal(e.category, Category.Straight);
  assert.equal(scoreHand(e.best), e.score);
  assert.equal(e.best.length, 5);
  for (const must of ["As", "3h", "4c", "5s"]) assert.ok(names(e.best).includes(must));
});

test("5장 전수 조합: 족보별 개수와 서로 다른 점수 7462개", () => {
  const counts = new Array<number>(9).fill(0);
  const distinct = new Set<number>();
  for (let a = 0; a < 48; a++)
    for (let b = a + 1; b < 49; b++)
      for (let c = b + 1; c < 50; c++)
        for (let d = c + 1; d < 51; d++)
          for (let e = d + 1; e < 52; e++) {
            const s = scoreHand([a, b, c, d, e]);
            counts[categoryOf(s)]!++;
            distinct.add(s);
          }
  assert.deepEqual(counts, [1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40]);
  assert.equal(distinct.size, 7462);
});

test("무작위 6·7장: 모든 5장 조합의 최댓값과 일치", () => {
  const rand = seeded(1);
  for (let i = 0; i < 6000; i++) {
    const cards = shuffle(fullDeck(), rand).slice(0, i % 3 === 0 ? 6 : 7);
    let best = 0;
    const pick = (from: number, chosen: number[]) => {
      if (chosen.length === 5) best = Math.max(best, scoreHand(chosen));
      else for (let k = from; k < cards.length; k++) pick(k + 1, [...chosen, cards[k]!]);
    };
    pick(0, []);
    const e = evaluate(cards);
    assert.equal(e.score, best, cards.map(cardToString).join(" "));
    assert.equal(e.best.length, 5);
    assert.equal(scoreHand(e.best), best);
    assert.ok(e.best.every((c) => cards.includes(c)));
  }
});
