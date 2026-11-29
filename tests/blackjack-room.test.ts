import test from "node:test";
import assert from "node:assert/strict";
import { chooseDealerGameMove, compareHands, type BlackjackPlayMove } from "../shared/blackjack.ts";
import { fullDeck, parseCard, parseCards } from "../shared/cards.ts";
import { BLACKJACK_TABLE, TIMING } from "../shared/rules.ts";
import { BlackjackRoom, createBlackjackRoomState } from "../worker/blackjack-room.ts";
import { seeded } from "./helpers.ts";

function table(mode: "ai" | "room", players: number, bots = 0, seed = 1) {
  let now = 1_000;
  const room = new BlackjackRoom(createBlackjackRoomState({ id: "t", mode, title: "방", botCount: bots }), {
    now: () => now,
    randomInt: seeded(seed),
  });
  for (let id = 1; id <= players; id++) {
    assert.ok(room.join({ userId: id, seatId: `s${id}`, name: `user${id}`, chips: 2000 }));
    room.connect(id);
  }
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

const cashouts = (room: BlackjackRoom) => room.state.outbox.filter((o) => o.type === "cashout");

test("승패: 내가 넘치면 패배, 블랙잭은 세 장 21보다 세다", () => {
  assert.equal(compareHands(parseCards("Ts 9d 5c"), parseCards("Th 8d 9c")), "lose");
  assert.equal(compareHands(parseCards("As Kd"), parseCards("7h 7d 7c")), "blackjack");
  assert.equal(compareHands(parseCards("7h 7d 7c"), parseCards("As Kd")), "lose");
  assert.equal(compareHands(parseCards("Ts 8d"), parseCards("Th 8c")), "push");
});

test("AI는 낮으면 받고, 높으면 멈추고, 11에서는 더블", () => {
  const all: BlackjackPlayMove[] = ["hit", "stand", "double", "split", "surrender"];
  const unpaired: BlackjackPlayMove[] = ["hit", "stand", "double", "surrender"];
  assert.equal(chooseDealerGameMove(parseCards("5s 3d"), parseCard("Tc"), unpaired), "hit");
  assert.equal(chooseDealerGameMove(parseCards("Ts 9d"), parseCard("7c"), unpaired), "stand");
  assert.equal(chooseDealerGameMove(parseCards("6s 5d"), parseCard("6c"), unpaired), "double");
  assert.equal(chooseDealerGameMove(parseCards("Ts 3d"), parseCard("6c"), unpaired), "stand");
  assert.equal(chooseDealerGameMove(parseCards("Ts 6d"), parseCard("Tc"), unpaired), "surrender");
  assert.equal(chooseDealerGameMove(parseCards("Ts 6d"), parseCard("Tc"), ["hit", "stand"]), "hit");
  assert.equal(chooseDealerGameMove(parseCards("8s 8d"), parseCard("Tc"), all), "split");
  assert.equal(chooseDealerGameMove(parseCards("Ts Td"), parseCard("6c"), all), "stand");
});

test("모두 걸면 바로 나누고, 덱과 딜러의 뒷면 카드는 보내지 않는다", () => {
  const t = table("room", 2);
  assert.equal(t.room.bet(1, 1, 100), null);
  assert.equal(t.room.state.phase, "betting");
  assert.ok(t.room.bet(1, 1, 100), "두 번 걸 수 없다");
  assert.ok(t.room.bet(2, 1, 5000), "가진 칩보다 많이 걸 수 없다");
  assert.equal(t.room.bet(2, 1, 100), null);
  assert.notEqual(t.room.state.phase, "betting");
  if (t.room.state.phase !== "result") {
    const view = t.room.viewFor(2)!;
    assert.equal(view.dealer.length, 1);
    assert.ok(!JSON.stringify(view).includes('"deck"'));
  }
});

test("여러 판을 돌려도 칩 계산이 맞고, 같은 요청은 두 번 처리되지 않는다", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const ai = seed % 2 === 0;
    const t = table(ai ? "ai" : "room", ai ? 1 : 3, ai ? 4 : 0, seed);
    const pick = seeded(seed + 500);
    const money = new Map(t.room.state.seats.filter((s) => s.userId !== null).map((s) => [s.userId!, s.stack]));
    for (let round = 0; round < 8; round++) {
      const roundNo = t.room.state.roundNo;
      for (const id of money.keys()) assert.equal(t.room.bet(id, roundNo, 100), null);
      for (let i = 0; i < 200 && t.room.state.phase !== "result"; i++) {
        const insuring = t.room.state.phase === "insurance";
        const seat = insuring
          ? t.room.state.seats.find((s) => s.insurance === null)!
          : t.room.state.seats[t.room.state.turn!]!;
        if (seat.userId === null) t.next();
        else {
          const version = t.room.state.version;
          const allowed = t.room.viewFor(seat.userId)!.you.moves;
          // 스플릿은 할 수 있으면 해서 자주 지나가게 한다
          const move = allowed.includes("split") ? "split" : allowed[pick(allowed.length)]!;
          assert.equal(t.room.act(seat.userId, version, move), null);
          assert.ok(t.room.act(seat.userId, version, move));
        }
      }
      assert.equal(t.room.state.phase, "result");
      for (const seat of t.room.state.seats) {
        if (seat.userId === null) continue;
        const staked = seat.hands.reduce((sum, hand) => sum + hand.bet, 0) + seat.insurance!;
        money.set(seat.userId, money.get(seat.userId)! - staked + seat.payout);
        assert.equal(seat.stack, money.get(seat.userId), `seed ${seed}`);
      }
      t.next();
      if (t.room.state.closed || t.room.state.seats.filter((s) => s.userId !== null).length < money.size) break;
    }
  }
});

test("판 중에 나가면 스탠드로 처리하고, 판이 끝난 뒤 정산한 칩을 한 번만 돌려준다", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const t = table("room", 2, 0, seed);
    t.room.bet(1, 1, 100);
    t.room.bet(2, 1, 100);
    if (t.room.state.phase !== "playing") continue;
    const first = t.room.state.seats[t.room.state.turn!]!.userId!;
    t.room.leave(first);
    assert.equal(cashouts(t.room).length, 0, "판이 끝나기 전에는 돌려주지 않는다");
    assert.equal(t.room.canConnect(first), false);
    const other = first === 1 ? 2 : 1;
    while ((t.room.state.phase as string) !== "result") {
      const move = (t.room.state.phase as string) === "insurance" ? "decline" : "stand";
      assert.equal(t.room.act(other, t.room.state.version, move), null);
    }
    const left = t.room.state.seats.find((s) => s.userId === first)!;
    const expected = 1900 + left.payout;
    t.next();
    assert.deepEqual(cashouts(t.room), [{ type: "cashout", seatId: `s${first}`, chips: expected }]);
    assert.equal(t.room.state.seats.length, 1);
  }
});

test("나누기 전에 나가면 건 칩까지 바로 돌려주고, 마지막 사람이 나가면 닫는다", () => {
  const t = table("room", 2);
  t.room.bet(1, 1, 500);
  t.room.leave(1);
  assert.deepEqual(cashouts(t.room), [{ type: "cashout", seatId: "s1", chips: 2000 }]);
  assert.equal(t.room.state.deadline, null);
  t.room.leave(2);
  assert.ok(t.room.state.closed);
  assert.equal(t.room.state.outbox.at(-1)!.type, "closed");
});

test("점검으로 닫으면 진행 중인 판에 건 칩도 돌려준다", () => {
  const t = table("ai", 1, 2, 3);
  t.room.bet(1, 1, 500);
  const done = t.room.state.phase === "result";
  const expected = done ? t.room.state.seats[0]!.stack : 2000;
  t.room.close("maintenance");
  assert.deepEqual(cashouts(t.room), [{ type: "cashout", seatId: "s1", chips: expected }]);
  assert.ok(t.room.state.closed);
});

test("베팅 시간을 연달아 놓치면 내보내고, 아무도 걸지 않으면 테이블을 닫는다", () => {
  const t = table("room", 2);
  for (let i = 0; i < BLACKJACK_TABLE.missedToKick; i++) {
    assert.equal(t.room.bet(1, t.room.state.roundNo, 10), null);
    t.next();
    while (t.room.state.phase === "playing" || t.room.state.phase === "insurance") t.next();
    if (t.room.state.phase === "result") t.next();
  }
  assert.deepEqual(t.room.state.seats.map((s) => s.userId), [1]);
  assert.deepEqual(cashouts(t.room), [{ type: "cashout", seatId: "s2", chips: 2000 }]);

  const idle = table("room", 1);
  idle.next();
  assert.ok(idle.room.state.closed);
});

test("접속이 끊긴 채 시간이 지나면 내보내고 칩을 돌려준다", () => {
  const t = table("room", 2);
  t.room.disconnect(2);
  t.wait(TIMING.disconnectGraceMs);
  t.room.tick();
  assert.deepEqual(cashouts(t.room), [{ type: "cashout", seatId: "s2", chips: 2000 }]);
});

/** 섞는 대신 정한 순서로 나눈다. 받는 순서: 딜러 2장, 자리마다 2장, 그 뒤는 추가로 뽑는 카드 */
function rigged(players: number, cards: string) {
  const t = table("room", players);
  const order = parseCards(cards);
  const rest = fullDeck().filter((c) => !order.includes(c));
  const target = [...order, ...rest];
  const deck = fullDeck();
  // shuffle(뒤에서부터 i와 randomInt(i+1)을 바꿈)의 결과가 target이 되는 난수를 만든다
  const picks: number[] = [];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = deck.indexOf(target[i]!);
    picks.push(j);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  const room = new BlackjackRoom(t.room.state, { now: () => 1_000, randomInt: () => picks.shift()! });
  for (let id = 1; id <= players; id++) assert.equal(room.bet(id, 1, 100), null);
  return room;
}

test("테이블 스플릿: 같은 사람의 차례가 이어지고, 더 건 칩이 테이블 칩에서 나간다", () => {
  const room = rigged(1, "Td 9h 8s 8c Ts 3d Tc");
  assert.equal(room.state.phase, "playing");
  assert.ok(room.viewFor(1)!.you.moves.includes("split"));
  assert.equal(room.act(1, room.state.version, "split"), null);
  assert.equal(room.state.turn, 0);
  assert.equal(room.viewFor(1)!.seats[0]!.active, 0);
  assert.equal(room.state.seats[0]!.stack, 1800);
  assert.equal(room.act(1, room.state.version, "stand"), null);
  assert.equal(room.viewFor(1)!.seats[0]!.active, 1);
  assert.equal(room.act(1, room.state.version, "double"), null);
  assert.equal(room.state.phase, "result");
  assert.equal(room.state.seats[0]!.stack, 2100);
});

test("테이블 인슈어런스: 각자 정할 때까지 딜러의 뒷면을 보내지 않고, 모두 정하면 확인한다", () => {
  const room = rigged(2, "Ad Kh Ts 8c 9s 9c");
  assert.equal(room.state.phase, "insurance");
  const view = room.viewFor(2)!;
  assert.equal(view.dealer.length, 1);
  assert.equal(view.dealerTotal, 11);
  assert.deepEqual(view.you.moves, ["insure", "decline"]);
  const version = room.state.version;
  assert.ok(room.act(1, version, "hit"));
  assert.equal(room.act(1, version, "insure"), null);
  assert.ok(room.act(1, version, "decline"), "두 번 정할 수 없다");
  assert.deepEqual(room.viewFor(1)!.you.moves, []);
  assert.equal(room.state.phase, "insurance");
  assert.equal(room.act(2, version, "decline"), null, "남이 정해도 같은 version으로 보낼 수 있다");
  assert.equal(room.state.phase, "result");
  assert.deepEqual(room.state.seats.map((s) => s.stack), [2000, 1900]);
});

test("테이블 인슈어런스: 시간이 지나거나 나가면 들지 않은 것으로 한다", () => {
  const room = rigged(2, "Ad 6h Ts 8c 9s 9c");
  room.leave(1);
  assert.equal(room.state.phase, "insurance");
  assert.equal(room.state.seats[0]!.insurance, 0);
  const late = new BlackjackRoom(room.state, { now: () => 1_000 + BLACKJACK_TABLE.turnMs, randomInt: seeded(1) });
  late.tick();
  assert.equal(late.state.phase, "playing");
  assert.equal(late.state.turn, 1, "나간 사람의 차례는 건너뛴다");
});

test("테이블 인슈어런스 중에 닫으면 인슈어런스까지 돌려준다", () => {
  const room = rigged(2, "Ad 6h Ts 8c 9s 9c");
  room.act(1, room.state.version, "insure");
  room.close("maintenance");
  assert.deepEqual(cashouts(room).map((c) => c.type === "cashout" && c.chips), [2000, 2000]);
});

test("테이블에서 카드가 모자라면 새 한 벌을 이어 쓴다", () => {
  const room = rigged(1, "Td 9h 8s 8c");
  room.state.deck = [];
  const fresh = new BlackjackRoom(room.state, { now: () => 1_000, randomInt: seeded(7) });
  assert.equal(fresh.act(1, fresh.state.version, "hit"), null);
  assert.equal(fresh.state.seats[0]!.hands[0]!.cards.length, 3);
});

test("스플릿이 없던 때 저장한 방 상태도 이어서 할 수 있다", () => {
  const state = createBlackjackRoomState({ id: "t", mode: "room", title: "방", botCount: 0 });
  Object.assign(state, { phase: "playing", turn: 0, dealer: parseCards("9c 8h"), deck: parseCards("2s"), version: 3 });
  state.seats.push({
    userId: 1, seatId: "s1", name: "user1", stack: 1800, connected: true, disconnectedAt: null, missed: 0, leaving: null,
    bet: 200, payout: 0, hand: parseCards("Ts 9d"), done: false, outcome: null,
  } as unknown as (typeof state.seats)[number]);
  const room = new BlackjackRoom(state, { now: () => 1_000, randomInt: seeded(1) });
  assert.equal(room.act(1, 3, "stand"), null);
  assert.equal(room.state.seats[0]!.stack, 2200);
});
