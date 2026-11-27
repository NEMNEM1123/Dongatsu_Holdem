import test from "node:test";
import assert from "node:assert/strict";
import { fullDeck, parseCards, shuffle, type Card, type RandomInt } from "../shared/cards.ts";
import {
  EngineError,
  applyAction,
  forceFold,
  legalActions,
  playerAt,
  startHand,
  type Action,
  type HandState,
} from "../shared/engine.ts";
import { seeded } from "./helpers.ts";

/**
 * 원하는 카드가 나오도록 덱을 만든다.
 * holes는 버튼 왼쪽부터의 분배 순서가 아니라 자리 번호 → 카드.
 */
function rigged(seats: number[], button: number, holes: Record<number, string>, board: string): Card[] {
  const order = [...seats.filter((s) => s > button), ...seats.filter((s) => s <= button)];
  const used = new Set<Card>();
  const take = (c: Card) => (used.add(c), c);
  const parsed = new Map(order.map((s) => [s, holes[s] ? parseCards(holes[s]!).map(take) : []]));
  const boardCards = board ? parseCards(board).map(take) : [];
  const spare = fullDeck().filter((c) => !used.has(c));
  const deck: Card[] = [];
  for (let round = 0; round < 2; round++) {
    for (const s of order) deck.push(parsed.get(s)![round] ?? spare.shift()!);
  }
  deck.push(...boardCards, ...spare);
  return deck;
}

function start(stacks: number[], button = 0, holes: Record<number, string> = {}, board = ""): HandState {
  const players = stacks.map((stack, seat) => ({ seat, id: `p${seat}`, stack }));
  const deck = rigged(players.map((p) => p.seat), button, holes, board);
  return startHand({ handNo: 1, players, button, sb: 10, bb: 20, deck }).state;
}

/** "c" 콜, "k" 체크, "f" 폴드, "a" 올인, "r200"/"b200" — 차례인 사람이 순서대로 행동 */
function play(state: HandState, script: string): HandState {
  for (const token of script.split(/\s+/).filter(Boolean)) {
    const kind = token[0]!;
    const amount = Number(token.slice(1));
    const action: Action =
      kind === "c" ? { type: "call" }
      : kind === "k" ? { type: "check" }
      : kind === "f" ? { type: "fold" }
      : kind === "a" ? { type: "allin" }
      : kind === "b" ? { type: "bet", amount }
      : { type: "raise", amount };
    state = applyAction(state, state.toAct!, action).state;
  }
  return state;
}

const stacks = (s: HandState) => s.players.map((p) => p.stack);
const total = (s: HandState) => s.players.reduce((n, p) => n + p.stack + (s.result ? 0 : p.committed), 0);

test("블라인드: 버튼 다음이 SB, 그다음이 BB, 그다음이 첫 행동", () => {
  const s = start([1000, 1000, 1000, 1000]);
  assert.deepEqual([s.sbSeat, s.bbSeat, s.toAct], [1, 2, 3]);
  assert.deepEqual(stacks(s), [1000, 990, 980, 1000]);
  assert.ok(s.players.every((p) => p.hole.length === 2));
  assert.equal(s.deck.length, 52 - 8);
});

test("베팅 라운드: 모두 콜하면 BB에게 옵션이 있고, 이후 버튼 다음부터", () => {
  let s = start([1000, 1000, 1000], 0);
  s = play(s, "c c");
  assert.equal(s.toAct, 2);
  assert.equal(s.street, "preflop");
  assert.equal(legalActions(s)!.canCheck, true);
  assert.equal(legalActions(s)!.canRaise, true);
  s = play(s, "k");
  assert.equal(s.street, "flop");
  assert.equal(s.board.length, 3);
  assert.equal(s.toAct, 1);
  s = play(s, "k k k");
  assert.equal(s.street, "turn");
  s = play(s, "k k k k k k");
  assert.equal(s.street, "complete");
  assert.equal(s.board.length, 5);
  assert.equal(total(s), 3000);
});

test("차례 아님·잘못된 행동은 거부하고 상태를 바꾸지 않는다", () => {
  const s = start([1000, 1000, 1000]);
  const before = structuredClone(s);
  assert.throws(() => applyAction(s, 1, { type: "fold" }), EngineError);
  assert.throws(() => applyAction(s, 0, { type: "check" }), EngineError);
  assert.throws(() => applyAction(s, 0, { type: "bet", amount: 100 }), EngineError);
  for (const amount of [39, 1001, 40.5, -1, NaN, Infinity]) {
    assert.throws(() => applyAction(s, 0, { type: "raise", amount }), EngineError, String(amount));
  }
  assert.throws(() => applyAction(s, 0, { type: "nope" } as unknown as Action), EngineError);
  applyAction(s, 0, { type: "call" });
  assert.deepEqual(s, before);
});

test("최소 레이즈는 직전 증가분 이상", () => {
  let s = start([5000, 5000, 5000]);
  assert.equal(legalActions(s)!.minRaiseTo, 40);
  s = play(s, "r100"); // +80
  assert.equal(legalActions(s)!.minRaiseTo, 180);
  assert.throws(() => play(s, "r179"), EngineError);
  s = play(s, "r400"); // +300
  assert.equal(legalActions(s)!.minRaiseTo, 700);
  s = play(s, "c c");
  assert.equal(s.street, "flop");
  assert.equal(legalActions(s)!.minRaiseTo, 20);
  assert.throws(() => play(s, "b19"), EngineError);
});

test("최소에 못 미치는 올인은 이미 행동한 사람에게 베팅을 다시 열지 않는다", () => {
  // 자리 0 버튼, 1 SB, 2 BB(150)
  let s = start([1000, 1000, 150], 0);
  s = play(s, "r100 c"); // 0이 100, 1 콜
  s = play(s, "a"); // 2 올인 150: 증가분 50 < 80
  assert.equal(s.currentBet, 150);
  let legal = legalActions(s)!;
  assert.equal(legal.seat, 0);
  assert.equal(legal.canRaise, false);
  assert.equal(legal.callAmount, 50);
  assert.throws(() => play(s, "r500"), EngineError);
  assert.throws(() => play(s, "a"), EngineError);
  s = play(s, "c");
  legal = legalActions(s)!;
  assert.equal(legal.seat, 1);
  assert.equal(legal.canRaise, false);
  s = play(s, "c");
  assert.equal(s.street, "flop");
});

test("아직 행동하지 않은 사람은 짧은 올인 뒤에도 레이즈할 수 있다", () => {
  let s = start([1000, 1000, 1000, 150], 0);
  // 3이 UTG: 150 올인은 정식 레이즈(+130)
  s = play(s, "a");
  assert.equal(legalActions(s)!.minRaiseTo, 280);
});

test("짧은 올인이 쌓여 정식 레이즈만큼 되면 다시 열린다", () => {
  let s = start([2000, 2000, 2000, 170, 230], 0);
  // UTG=3: 폴드 대신 순서 3,4,0,1,2
  s = play(s, "c c r100 c c"); // 3콜 4콜 0레이즈100 1콜 2콜
  s = play(s, "a"); // 3: 170 (+70, 짧음)
  s = play(s, "a"); // 4: 230 (+60, 짧음, 누적 +130 ≥ 80)
  assert.equal(legalActions(s)!.seat, 0);
  assert.equal(legalActions(s)!.canRaise, true);
  assert.equal(legalActions(s)!.minRaiseTo, 310);
});

test("모두 폴드하면 카드 공개 없이 남은 사람이 가져간다", () => {
  let s = start([1000, 1000, 1000]);
  s = play(s, "r100 f f");
  assert.equal(s.street, "complete");
  assert.equal(s.board.length, 0);
  assert.deepEqual(s.result!.reveals, []);
  assert.deepEqual(s.result!.refund, { seat: 0, amount: 80 });
  assert.deepEqual(stacks(s), [1030, 990, 980]);
});

test("헤즈업: 버튼이 SB, 프리플랍 먼저, 플랍부터 나중", () => {
  let s = start([1000, 1000], 1);
  assert.deepEqual([s.sbSeat, s.bbSeat, s.toAct], [1, 0, 1]);
  s = play(s, "c k");
  assert.equal(s.street, "flop");
  assert.equal(s.toAct, 0);
});

test("BB가 모자란 칩으로 올인하면 상대는 그만큼만 맞추면 된다", () => {
  // SB가 이미 BB의 올인액보다 많이 냈으면 행동 없이 끝까지 진행
  const s = start([1000, 5], 0, { 0: "As Ad", 1: "Ks Kd" }, "2c 7h 9d Jc 3s");
  assert.equal(s.street, "complete");
  assert.deepEqual(stacks(s), [1005, 0]);

  let t = start([1000, 15], 0);
  assert.equal(legalActions(t)!.callAmount, 5);
  assert.equal(legalActions(t)!.canRaise, false);
  t = play(t, "c");
  assert.equal(t.street, "complete");
  assert.equal(total(t), 1015);
});

test("사이드 팟: 네 명이 서로 다른 금액으로 올인", () => {
  // 스택이 작은 순서대로 강한 패
  let s = start([100, 300, 600, 1000], 0, { 0: "As Ad", 1: "Ks Kd", 2: "Qs Qd", 3: "Js Jd" }, "2c 7h 9d 4c 3s");
  s = play(s, "a a a a");
  assert.equal(s.street, "complete");
  assert.deepEqual(
    s.result!.pots.map((p) => [p.amount, p.eligible, p.winners.map((w) => w.seat)]),
    [
      [400, [0, 1, 2, 3], [0]],
      [600, [1, 2, 3], [1]],
      [600, [2, 3], [2]],
    ],
  );
  assert.deepEqual(s.result!.refund, { seat: 3, amount: 400 });
  assert.deepEqual(stacks(s), [400, 600, 600, 400]);
});

test("사이드 팟: 짧은 스택이 약하면 가장 센 사람이 전부", () => {
  let s = start([100, 300, 600], 0, { 0: "2s 3d", 1: "Ks Kd", 2: "As Ad" }, "Tc 7h 9d 4c 8s");
  s = play(s, "a a c"); // 마지막 사람은 콜만 가능
  assert.deepEqual(stacks(s), [0, 0, 1000]);
});

test("사이드 팟: 폴드한 사람의 칩은 팟에 남고 자격은 없다", () => {
  let s = start([1000, 1000, 100], 0, { 0: "Ks Kd", 1: "Qs Qd", 2: "As Ad" }, "2c 7h 9d 4c 3s");
  s = play(s, "r300 c c"); // 2는 100 올인 콜
  s = play(s, "k b200 f"); // 1 체크, 0 벳, 1 폴드
  assert.equal(s.street, "complete");
  // 메인 300 → 2번, 사이드 400 → 0번 (콜 안 된 200은 반환)
  assert.deepEqual(stacks(s), [1000 - 500 + 200 + 400, 700, 300]);
});

test("동점은 나누고, 나머지 칩은 버튼 왼쪽에서 가까운 승자부터", () => {
  // 보드가 로열: 남은 모두 동점. SB(1)가 폴드해 팟이 홀수가 되게 한다
  const s0 = start([1000, 1000, 1000], 0, {}, "As Ks Qs Js Ts");
  let s = play(s0, "c f k");
  s = play(s, "k k k k k k");
  assert.equal(s.street, "complete");
  // 팟 50 → 25/25
  assert.deepEqual(stacks(s), [1005, 990, 1005]);

  let t = startHand({
    handNo: 1,
    players: [0, 1, 2].map((seat) => ({ seat, id: `p${seat}`, stack: 1000 })),
    button: 0,
    sb: 5,
    bb: 20,
    deck: rigged([0, 1, 2], 0, {}, "As Ks Qs Js Ts"),
  }).state;
  t = play(t, "c f k k k k k k k");
  // 팟 45: 버튼(0) 왼쪽에서 가까운 승자는 2번
  assert.deepEqual(stacks(t), [1002, 995, 1003]);
});

test("쇼다운 공개 순서: 마지막 공격자부터, 없으면 버튼 왼쪽부터", () => {
  let s = start([1000, 1000, 1000], 0);
  s = play(s, "c c k k k k k k k k k k");
  assert.deepEqual(s.result!.reveals.map((r) => r.seat), [1, 2, 0]);

  let t = start([1000, 1000, 1000], 0);
  t = play(t, "c c k k k k k k k"); // 리버까지
  t = play(t, "k b50 c c");
  assert.deepEqual(t.result!.reveals.map((r) => r.seat), [2, 0, 1]);
});

test("forceFold: 차례가 아닌 사람이 나가도 진행이 이어진다", () => {
  let s = start([1000, 1000, 1000, 1000], 0);
  assert.equal(s.toAct, 3);
  s = forceFold(s, 1).state;
  assert.equal(s.toAct, 3);
  s = forceFold(s, 3).state;
  assert.equal(s.toAct, 0);
  s = forceFold(s, 0).state;
  assert.equal(s.street, "complete");
  assert.equal(total(s), 4000);
});

test("forceFold: 블라인드를 낸 두 사람이 모두 나가도 칩이 사라지지 않는다", () => {
  let s = start([1000, 1000, 1000], 0);
  s = forceFold(s, 1).state;
  s = forceFold(s, 2).state;
  assert.equal(s.street, "complete");
  assert.equal(total(s), 3000);
  assert.equal(playerAt(s, 0).stack, 1020);
});

/** 합법적인 행동 중 하나를 무작위로 고른다 */
function randomAction(s: HandState, rand: RandomInt): Action {
  const legal = legalActions(s)!;
  const options: Action[] = [{ type: "fold" }];
  if (legal.canCheck) options.push({ type: "check" }, { type: "check" });
  else options.push({ type: "call" }, { type: "call" });
  if (legal.canRaise) {
    const span = legal.maxRaiseTo - legal.minRaiseTo + 1;
    const amount = legal.minRaiseTo + rand(span);
    options.push({ type: s.currentBet === 0 ? "bet" : "raise", amount }, { type: "allin" });
  }
  return options[rand(options.length)]!;
}

test("무작위 2만 핸드: 칩 총합이 보존되고 항상 끝난다 (이탈 포함)", () => {
  const rand = seeded(7);
  for (let hand = 0; hand < 20_000; hand++) {
    const n = 2 + rand(5);
    const players = Array.from({ length: n }, (_, seat) => ({ seat, id: `p${seat}`, stack: 1 + rand(hand % 2 ? 60 : 2000) }));
    const sum = players.reduce((a, p) => a + p.stack, 0);
    let s = startHand({ handNo: hand, players, button: rand(n), sb: 10, bb: 20, deck: shuffle(fullDeck(), rand) }).state;
    for (let step = 0; s.street !== "complete"; step++) {
      assert.ok(step < 500, "끝나지 않는 핸드");
      assert.equal(total(s), sum);
      assert.notEqual(s.toAct, null);
      if (rand(25) === 0) s = forceFold(s, rand(n)).state;
      else s = applyAction(s, s.toAct!, randomAction(s, rand)).state;
    }
    assert.equal(total(s), sum, `hand ${hand}`);
    assert.ok(s.players.every((p) => p.stack >= 0 && Number.isInteger(p.stack)));
    const potSum = s.result!.pots.reduce((a, p) => a + p.amount, 0);
    const won = s.result!.pots.reduce((a, p) => a + p.winners.reduce((b, w) => b + w.amount, 0), 0);
    assert.equal(potSum, won);
  }
});
