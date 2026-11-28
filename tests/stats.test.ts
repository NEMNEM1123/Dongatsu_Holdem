import test from "node:test";
import assert from "node:assert/strict";
import { BLACKJACK_TABLE, TIMING } from "../shared/rules.ts";
import { BlackjackRoom, createBlackjackRoomState } from "../worker/blackjack-room.ts";
import { OneCardRoom, createOneCardState } from "../worker/onecard-room.ts";
import { seeded } from "./helpers.ts";
import { Harness } from "./room-harness.ts";

const reports = (h: Harness) => h.outbox.flatMap((m) => (m.type === "report" ? [m.report] : []));

test("홀덤: 시간은 참여한 사람 수만큼 더하고, 이어지는 핸드는 사이 시간도 센다", () => {
  const h = new Harness();
  h.join(1);
  h.join(2);
  h.advance(TIMING.firstHandDelayMs);
  const first = h.now;
  h.now += 5_000;
  h.act({ type: "fold" });
  assert.deepEqual(reports(h)[0]!.play, { ms: 2 * 5_000, turns: 1 });
  h.advance(TIMING.nextHandDelayMs);
  h.now += 4_000;
  h.act({ type: "fold" });
  assert.deepEqual(reports(h)[1]!.play, { ms: 2 * (h.now - first - 5_000), turns: 1 });
});

test("홀덤: AI의 행동은 턴으로 세지 않는다", () => {
  const h = new Harness("ai");
  h.join(1);
  h.room.addBots(3, "easy");
  let mine = 0;
  for (let i = 0; i < 300 && reports(h).length < 5; i++) {
    if (h.state.hand && h.state.hand.street !== "complete" && h.state.players.find((p) => p.seat === h.state.hand!.toAct)?.userId === 1) {
      h.act({ type: "fold" });
      mine++;
    } else assert.ok(h.step());
  }
  assert.equal(reports(h).reduce((sum, r) => sum + r.play!.turns, 0), mine);
});

test("원카드: 4명이 한 판 하면 시간이 네 배이고, 먼저 나간 사람은 나갈 때까지만 센다", () => {
  let now = 0;
  const room = new OneCardRoom(
    createOneCardState({ id: "t", mode: "room", stake: 100, title: "방", hostUserId: 1, botCount: 0 }),
    { now: () => now, randomInt: seeded(1) },
  );
  for (let id = 1; id <= 4; id++) {
    room.join({ userId: id, seatId: `s${id}`, name: `u${id}` });
    room.connect(id);
  }
  room.start(1);
  const turn = room.state.game!.turn;
  assert.equal(room.draw(turn + 1, room.state.game!.turnNo), null);
  now = 10_000;
  room.leave(1);
  now = 60_000;
  for (const id of [2, 3, 4]) room.leave(id);
  const play = room.state.outbox.filter((o) => o.type === "play");
  // 마지막 한 명이 남는 순간 판이 끝난다
  assert.deepEqual(play, [{ type: "play", ms: 10_000 + 3 * 60_000, turns: 1 }]);
});

test("블랙잭 테이블: 첫 베팅부터 결과까지를 건 사람마다 세고, 판마다 한 번 보고한다", () => {
  let now = 0;
  const room = new BlackjackRoom(createBlackjackRoomState({ id: "t", mode: "room", title: "방", botCount: 0 }), {
    now: () => now,
    randomInt: seeded(4),
  });
  for (let id = 1; id <= 3; id++) {
    room.join({ userId: id, seatId: `s${id}`, name: `u${id}`, chips: 2000 });
    room.connect(id);
  }
  room.bet(1, 1, 10);
  now = 3_000;
  room.bet(2, 1, 10);
  room.bet(3, 1, 10);
  let stands = 0;
  while ((room.state.phase as string) === "playing") {
    now += 1_000;
    assert.equal(room.act(room.state.seats[room.state.turn!]!.userId!, room.state.version, "stand"), null);
    stands++;
  }
  assert.deepEqual(room.state.outbox.filter((o) => o.type === "play"), [
    { type: "play", roundNo: 1, ms: 3 * (now + BLACKJACK_TABLE.resultMs), turns: stands },
  ]);
});
