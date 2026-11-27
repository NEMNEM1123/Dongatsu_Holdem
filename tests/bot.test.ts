import test from "node:test";
import assert from "node:assert/strict";
import { fullDeck, parseCards, shuffle } from "../shared/cards.ts";
import { botViewFor, chenScore, decide, estimateEquity, observeHand, type BotMemory } from "../shared/bot.ts";
import { applyAction, startHand, type HandEvent, type HandState } from "../shared/engine.ts";
import { DIFFICULTIES, type Difficulty } from "../shared/protocol.ts";
import { Harness } from "./room-harness.ts";
import { seeded } from "./helpers.ts";

/** 봇끼리 한 핸드. 봇의 행동이 엔진에서 거부되면 테스트가 실패한다 */
function botHand(
  difficulties: Difficulty[],
  stack: number,
  button: number,
  seed: number,
  memory: BotMemory,
  onTurn?: (hand: HandState, history: HandEvent[]) => void,
): HandState {
  const rand = seeded(seed);
  const players = difficulties.map((_, seat) => ({ seat, id: `b${seat}`, stack }));
  let step = startHand({ handNo: 1, players, button, sb: 10, bb: 20, deck: shuffle(fullDeck(), rand) });
  const history = [...step.events];
  for (let i = 0; step.state.street !== "complete"; i++) {
    assert.ok(i < 300);
    const hand = step.state;
    onTurn?.(hand, history);
    const seat = hand.toAct!;
    const action = decide(botViewFor(hand, seat, history, memory), difficulties[seat]!, rand);
    step = applyAction(hand, seat, action);
    history.push(...step.events);
  }
  observeHand(memory, players, history);
  return step.state;
}

test("봇 입력에는 상대 카드와 덱이 없고, 바꿔도 판단이 같다", () => {
  const memory: BotMemory = {};
  let checked = 0;
  for (let n = 0; n < 40; n++) {
    botHand(["hard", "normal", "easy", "hard"], 2000, n % 4, n, memory, (hand, history) => {
      const seat = hand.toAct!;
      const mine = hand.players.find((p) => p.seat === seat)!;
      const tampered = structuredClone(hand);
      const visible = new Set([...mine.hole, ...hand.board]);
      const rest = shuffle(fullDeck().filter((c) => !visible.has(c)), seeded(n + 99));
      for (const p of tampered.players) if (p.seat !== seat) p.hole = [rest.pop()!, rest.pop()!];
      tampered.deck = rest;

      const a = botViewFor(hand, seat, history, memory);
      const b = botViewFor(tampered, seat, history, memory);
      assert.deepEqual(b, a);
      for (const difficulty of DIFFICULTIES) {
        assert.deepEqual(decide(b, difficulty, seeded(5)), decide(a, difficulty, seeded(5)));
      }
      const keys = JSON.stringify(a);
      assert.ok(!keys.includes('"deck"') && !keys.includes('"players"'));
      checked++;
    });
  }
  assert.ok(checked > 200);
});

test("승률 추정이 알려진 값에 가깝다", () => {
  const aces = estimateEquity(parseCards("As Ad"), [], [-2], 4000, seeded(1));
  assert.ok(Math.abs(aces - 0.85) < 0.03, String(aces));
  const trash = estimateEquity(parseCards("7s 2d"), [], [-2], 4000, seeded(2));
  assert.ok(Math.abs(trash - 0.35) < 0.03, String(trash));
  assert.equal(estimateEquity(parseCards("As Ks"), parseCards("Qs Js Ts 2d 3c"), [-2, -2], 300, seeded(3)), 1);
});

test("Chen 점수 순서", () => {
  const s = (t: string) => chenScore(...(parseCards(t) as [number, number]));
  assert.ok(s("As Ad") > s("Ks Kd"));
  assert.ok(s("As Ks") > s("As Kd"));
  assert.ok(s("As Kd") > s("7s 2d"));
});

test("성향 기록: 공개된 행동만 센다", () => {
  const memory: BotMemory = {};
  const players = [0, 1, 2].map((seat) => ({ seat, id: `p${seat}` }));
  observeHand(memory, players, [
    { type: "blind", seat: 1, kind: "sb", amount: 10 },
    { type: "action", seat: 0, action: "raise", amount: 60, to: 60, allIn: false },
    { type: "action", seat: 1, action: "fold", amount: 0, to: 10, allIn: false },
    { type: "action", seat: 2, action: "call", amount: 40, to: 60, allIn: false },
    { type: "street", street: "flop", cards: [1, 2, 3] },
    { type: "action", seat: 2, action: "bet", amount: 20, to: 20, allIn: false },
  ]);
  assert.deepEqual(memory.p0, { hands: 1, vpip: 1, pfr: 1, raises: 1, calls: 0, folds: 0 });
  assert.deepEqual(memory.p1, { hands: 1, vpip: 0, pfr: 0, raises: 0, calls: 0, folds: 1 });
  assert.deepEqual(memory.p2, { hands: 1, vpip: 1, pfr: 0, raises: 1, calls: 1, folds: 0 });
});

/** 같은 덱을 자리만 바꿔 치러 카드 운을 줄이고, 첫 번째 난이도의 순이익(BB)을 잰다 */
function duel(a: Difficulty, b: Difficulty, deals: number): number {
  const memory: BotMemory = {};
  let net = 0;
  for (let n = 0; n < deals; n++) {
    for (const swap of [false, true]) {
      const seats: Difficulty[] = swap ? [b, a] : [a, b];
      const end = botHand(seats, 2000, n % 2, 1000 + n, memory);
      const mine = end.players[swap ? 1 : 0]!;
      net += mine.stack - mine.startStack;
    }
  }
  return net / 20;
}

test("보통·어려움은 쉬움을 상대로 칩을 딴다", () => {
  const normal = duel("normal", "easy", 600);
  const hard = duel("hard", "easy", 600);
  console.log(`# 1200핸드 순이익(BB): 보통 vs 쉬움 ${normal.toFixed(0)}, 어려움 vs 쉬움 ${hard.toFixed(0)}`);
  assert.ok(normal > 0, `normal ${normal}`);
  assert.ok(hard > 0, `hard ${hard}`);
});

for (const difficulty of DIFFICULTIES) {
  test(`AI 대전: 봇 5명(${difficulty})과 150핸드를 오류 없이 진행`, (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const h = new Harness("ai", { seed: 11, difficulty });
    h.join(1, 2000);
    h.room.addBots(5);
    let rebuys = 0;
    for (let i = 0; h.state.handNo < 150; i++) {
      assert.ok(i < 40_000, "진행이 멈췄습니다");
      const me = h.room.playerByUser(1);
      if (!me || h.state.closed) break;
      // 파산으로 끝나지 않게 테스트에서만 칩을 채운다
      if (me.stack < 200 && h.state.hand?.street === "complete") {
        me.stack = 2000;
        h.state.bustAt = null;
        rebuys++;
        h.room.connect(1); // 다음 핸드를 다시 예약
      }
      const hand = h.state.hand;
      if (hand && hand.street !== "complete" && hand.toAct === me.seat) {
        // 사람은 콜 위주, 가끔 폴드
        assert.equal(i % 4 === 0 && !hand.players.every((p) => p.allIn) ? h.act({ type: "fold" }) : h.passive(), null);
      } else if (!h.step()) {
        assert.fail("예정된 일이 없는데 핸드가 끝나지 않았습니다");
      }
      assert.equal(h.state.players.length, 6);
    }
    assert.equal(h.state.handNo, 150, `재충전 ${rebuys}`);
    assert.equal(errors.mock.callCount(), 0, "봇 행동이 거부됐습니다");
  });
}
