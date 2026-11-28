import test from "node:test";
import assert from "node:assert/strict";
import { parseCard, parseCards, type Card } from "../shared/cards.ts";
import {
  BLACK_JOKER, COLOR_JOKER, canPlay, drawCards, forfeit, oneCardDeck, playCard, startOneCard, type OneCardState,
} from "../shared/onecard.ts";
import { ONECARD, TIMING } from "../shared/rules.ts";
import { OneCardRoom, createOneCardState } from "../worker/onecard-room.ts";
import { seeded } from "./helpers.ts";

const c = parseCard;

/** 원하는 손패와 바닥 카드로 만든 상태 */
function setup(hands: string[], top: string): OneCardState {
  const state = startOneCard(hands.length, seeded(1), 0);
  state.players = hands.map((h) => ({ hand: parseCards(h), out: false }));
  state.top = c(top);
  state.pile = [state.top];
  state.suit = state.top & 3;
  const used = new Set([state.top, ...state.players.flatMap((p) => p.hand)]);
  state.deck = oneCardDeck().filter((card) => !used.has(card));
  return state;
}

const allCards = (s: OneCardState): Card[] => [...s.deck, ...s.pile, ...s.players.flatMap((p) => p.hand)].sort((a, b) => a - b);

test("무늬나 숫자가 같아야 낸다. 7은 무늬를 정해야 한다", () => {
  const s = setup(["5s 9h 7s Kd", "3c 4c"], "9s");
  assert.equal(playCard(s, 0, c("Kd")), null);
  assert.equal(playCard(s, 1, c("3c")), null, "차례가 아니다");
  assert.ok(playCard(s, 0, c("9h")));
  assert.equal(playCard(s, 0, c("7s")), null);
  const changed = playCard(s, 0, c("7s"), 3)!.state;
  assert.equal(changed.suit, 3);
  assert.ok(canPlay(changed, c("3c")));
});

test("공격은 같거나 센 공격 카드로만 넘기고, 못 넘기면 쌓인 만큼 받는다", () => {
  let s = setup(["2s 5s 8d", "2h 3h 4h As"], "9s");
  s = playCard(s, 0, c("2s"))!.state;
  assert.equal(s.attack, 2);
  assert.equal(canPlay(s, c("3h")), false);
  s = playCard(s, 1, c("2h"))!.state;
  assert.equal(s.attack, 4);
  s = drawCards(s, 0, seeded(2))!.state;
  assert.equal(s.attack, 0);
  assert.equal(s.players[0]!.hand.length, 6);
  const joker = { top: BLACK_JOKER, suit: null, attack: 5 };
  assert.ok(canPlay(joker, COLOR_JOKER));
  assert.equal(canPlay(joker, c("As")), false);
  assert.equal(canPlay({ top: c("As"), suit: 0, attack: 5 }, c("Ah")), false);
  assert.ok(canPlay({ top: COLOR_JOKER, suit: null, attack: 0 }, c("3h")));
});

test("J는 건너뛰고, Q는 방향을 바꾸고, K는 한 번 더. 둘이면 Q도 한 번 더", () => {
  const three = (card: string) => playCard(setup([`${card} 3d`, "4c 5c", "6c 8c"], "9s"), 0, c(card))!.state;
  assert.equal(three("Js").turn, 2);
  assert.equal(three("Qs").turn, 2);
  assert.equal(three("Qs").dir, -1);
  assert.equal(three("Ks").turn, 0);
  assert.equal(playCard(setup(["Qs 3d", "4c 5c"], "9s"), 0, c("Qs"))!.state.turn, 0);
});

test("마지막 카드를 내면 승리, 20장이 되면 파산하고 카드는 덱으로 돌아간다", () => {
  assert.equal(playCard(setup(["2s", "4c 5c"], "9s"), 0, c("2s"))!.state.winner, 0);
  const s = setup(["3c 4c", "5c 6c"], "9s");
  s.players[0]!.hand.push(...s.deck.splice(0, 13));
  s.attack = 7;
  const after = drawCards(s, 0, seeded(3))!.state;
  assert.ok(after.players[0]!.out);
  assert.equal(after.winner, 1);
  assert.deepEqual(allCards(after), oneCardDeck());
});

test("나간 사람은 건너뛰고 한 명만 남으면 승리", () => {
  const s = setup(["3c 4c", "5c 6c", "8c 9c"], "9s");
  const two = forfeit(s, 0).state;
  assert.equal(two.turn, 1);
  assert.equal(forfeit(two, 1).state.winner, 2);
});

function makeRoom(mode: "ai" | "room", botCount: number, seed = 1) {
  let now = 1_000;
  const random = seeded(seed);
  const room = new OneCardRoom(
    createOneCardState({ id: "t", mode, stake: 100, title: "방", hostUserId: 1, botCount }),
    { now: () => now, randomInt: random },
  );
  return {
    room,
    wait: (ms: number) => (now += ms),
    /** 다음 알람까지 시간을 옮겨 처리 */
    next: () => {
      const at = room.nextWakeAt();
      assert.ok(at !== null);
      now = Math.max(now, at);
      room.tick();
    },
  };
}

function joined(count: number, seed = 1) {
  const t = makeRoom("room", 0, seed);
  for (let id = 1; id <= count; id++) {
    assert.ok(t.room.join({ userId: id, seatId: `s${id}`, name: `user${id}` }));
    t.room.connect(id);
  }
  return t;
}

const settlements = (room: OneCardRoom) => room.state.outbox.filter((o) => o.type !== "room" && o.type !== "play");

test("AI전: 어떤 판도 끝까지 진행되고 정산 통지는 한 번, 카드 54장은 유지된다", () => {
  for (let seed = 1; seed <= 150; seed++) {
    const t = makeRoom("ai", 1 + (seed % 3), seed);
    t.room.join({ userId: 1, seatId: "s1", name: "me" });
    assert.equal(t.room.state.game, null, "접속하기 전에는 시작하지 않는다");
    t.room.connect(1);
    const pick = seeded(seed + 1000);
    for (let i = 0; i < 2000 && !t.room.state.closed; i++) {
      const view = t.room.viewFor(1)!;
      assert.deepEqual(allCards(t.room.state.game!), oneCardDeck());
      if (view.table!.turn === 0) {
        const card = view.you.playable[pick(view.you.playable.length || 1)];
        const error = card === undefined ? t.room.draw(1, view.table!.turnNo) : t.room.play(1, view.table!.turnNo, card, 0);
        assert.equal(error, null);
        assert.ok(t.room.draw(1, view.table!.turnNo), "같은 요청은 두 번 처리하지 않는다");
      } else t.next();
    }
    assert.ok(t.room.state.closed, `seed ${seed}`);
    assert.deepEqual(settlements(t.room).map((o) => o.type), ["finish"]);
  }
});

test("방: 다른 사람의 손패와 덱은 보내지 않는다", () => {
  const t = joined(3);
  assert.equal(t.room.start(2), "방장만 시작할 수 있습니다");
  assert.equal(t.room.start(1), null);
  const view = t.room.viewFor(2)!;
  assert.equal(view.you.hand.length, ONECARD.handSize);
  assert.deepEqual(view.seats.map((s) => s.count), [7, 7, 7]);
  assert.ok(!JSON.stringify(view).includes('"deck"'));
  assert.ok(!JSON.stringify(view).includes('"hand":[]'));
  assert.equal(view.prize, 300);
  assert.equal(t.room.join({ userId: 9, seatId: "s9", name: "late" }), false);
});

test("방: 시작 전에 나가면 환불, 방장은 다음 사람. 시작 후에 나가면 환불 없이 남은 사람이 이긴다", () => {
  const t = joined(3);
  t.room.leave(1);
  assert.deepEqual(settlements(t.room), [{ type: "leave", seatId: "s1", refund: true }]);
  assert.equal(t.room.state.hostUserId, 2);
  assert.equal(t.room.start(2), null);
  t.room.state.outbox = [];
  t.room.leave(3);
  assert.deepEqual(settlements(t.room), [{ type: "leave", seatId: "s3", refund: false }, { type: "finish", winnerSeatId: "s2" }]);
  assert.equal(t.room.state.result!.prize, 200);
  assert.ok(t.room.state.closed);
});

test("방: 시간을 두 번 연달아 넘기면 탈락한다", () => {
  const t = joined(2);
  t.room.start(1);
  for (let i = 0; i < 6 && !t.room.state.closed; i++) {
    const turnUser = t.room.state.game!.turn + 1;
    if (turnUser === 1) t.next();
    else assert.equal(t.room.draw(2, t.room.state.game!.turnNo), null);
  }
  assert.equal(t.room.state.result!.winnerName, "user2");
});

test("방: 접속이 끊긴 채 시작 전이면 환불하고, 모두 나가면 닫는다", () => {
  const t = makeRoom("room", 0);
  t.room.join({ userId: 1, seatId: "s1", name: "a" });
  t.wait(TIMING.disconnectGraceMs);
  t.room.tick();
  assert.deepEqual(settlements(t.room), [{ type: "leave", seatId: "s1", refund: true }, { type: "abort" }]);
});

test("원카드: 본인이 먼저 외치면 안전하고, 남이 먼저 외치면 한 장 받는다", () => {
  for (const [caller, expected] of [[1, 1], [2, 2]] as const) {
    const t = joined(2);
    t.room.start(1);
    const game = t.room.state.game!;
    const state = setup(["5s 8d", "3c 4c"], "9s");
    Object.assign(game, state, { turn: 0 });
    assert.equal(t.room.play(1, game.turnNo, c("5s")), null);
    assert.equal(t.room.viewFor(2)!.callSeat, 0);
    t.room.shout(caller);
    t.room.shout(2);
    assert.equal(t.room.state.game!.players[0]!.hand.length, expected);
    assert.equal(t.room.state.call, null);
  }
});

test("AI전 상금 비율은 인원수 배보다 낮고 정수 칩이 된다", () => {
  for (let bots = 1; bots < ONECARD.maxPlayers; bots++) {
    assert.ok(ONECARD.aiPayoutPercent[bots]! < (bots + 1) * 100);
    for (const stake of ONECARD.stakes) assert.ok(Number.isInteger((stake * ONECARD.aiPayoutPercent[bots]!) / 100));
  }
});
