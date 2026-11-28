import test from "node:test";
import assert from "node:assert/strict";
import { chooseDealerGameMove, compareHands } from "../shared/blackjack.ts";
import { parseCard, parseCards } from "../shared/cards.ts";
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
  assert.equal(chooseDealerGameMove(parseCards("5s 3d"), parseCard("Tc"), true), "hit");
  assert.equal(chooseDealerGameMove(parseCards("Ts 9d"), parseCard("7c"), true), "stand");
  assert.equal(chooseDealerGameMove(parseCards("6s 5d"), parseCard("6c"), true), "double");
  assert.equal(chooseDealerGameMove(parseCards("Ts 3d"), parseCard("6c"), true), "stand");
});

test("모두 걸면 바로 나누고, 덱과 딜러의 뒷면 카드는 보내지 않는다", () => {
  const t = table("room", 2);
  assert.equal(t.room.bet(1, 1, 100), null);
  assert.equal(t.room.state.phase, "betting");
  assert.ok(t.room.bet(1, 1, 100), "두 번 걸 수 없다");
  assert.ok(t.room.bet(2, 1, 5000), "가진 칩보다 많이 걸 수 없다");
  assert.equal(t.room.bet(2, 1, 100), null);
  assert.notEqual(t.room.state.phase, "betting");
  if (t.room.state.phase === "playing") {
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
      for (let i = 0; i < 100 && t.room.state.phase === "playing"; i++) {
        const seat = t.room.state.seats[t.room.state.turn!]!;
        if (seat.userId === null) t.next();
        else {
          const version = t.room.state.version;
          const move = t.room.viewFor(seat.userId)!.you.canDouble && pick(3) === 0 ? "double" : pick(2) ? "hit" : "stand";
          assert.equal(t.room.act(seat.userId, version, move), null);
          assert.ok(t.room.act(seat.userId, version, move));
        }
      }
      assert.equal(t.room.state.phase, "result");
      for (const seat of t.room.state.seats) {
        if (seat.userId === null) continue;
        money.set(seat.userId, money.get(seat.userId)! - seat.bet + seat.payout);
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
    while ((t.room.state.phase as string) === "playing") assert.equal(t.room.act(other, t.room.state.version, "stand"), null);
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
    while (t.room.state.phase === "playing") t.next();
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
