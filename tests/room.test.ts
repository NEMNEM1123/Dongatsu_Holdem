import test from "node:test";
import assert from "node:assert/strict";
import { fullDeck } from "../shared/cards.ts";
import { MAX_SEATS, ROOM, TIMING } from "../shared/rules.ts";
import { Room } from "../worker/room.ts";
import { Harness } from "./room-harness.ts";

function two(): Harness {
  const h = new Harness();
  h.join(1);
  h.join(2);
  h.advance(TIMING.firstHandDelayMs);
  return h;
}

test("두 명이 모이면 핸드를 시작한다", () => {
  const h = new Harness();
  h.join(1);
  h.advance(10_000);
  assert.equal(h.state.handNo, 0);
  h.join(2);
  h.advance(TIMING.firstHandDelayMs);
  assert.equal(h.state.handNo, 1);
});

test("핸드 도중 들어온 사람은 다음 핸드부터", () => {
  const h = two();
  h.join(3);
  const view = h.room.viewFor(3)!;
  const me = view.seats.find((s) => s.seat === view.you.seat)!;
  assert.equal(me.status, "waiting");
  assert.equal(me.cards, null);
  assert.equal(view.you.legal, null);
  h.act({ type: "fold" });
  h.advance(TIMING.nextHandDelayMs);
  assert.equal(h.state.hand!.players.length, 3);
});

test("차례가 아니거나, 금액이 틀리거나, 반복해서 보낸 행동은 거부한다", () => {
  const h = two();
  const hand = h.state.hand!;
  const first = h.turnUser();
  const other = first === 1 ? 2 : 1;
  assert.ok(h.room.action(other, hand.handNo, hand.actionSeq, { type: "fold" }));
  assert.ok(h.room.action(first, hand.handNo, hand.actionSeq, { type: "raise", amount: 21 }));
  assert.ok(h.room.action(first, hand.handNo, hand.actionSeq, { type: "raise", amount: "400" }));
  assert.ok(h.room.action(first, hand.handNo, hand.actionSeq, null));
  assert.ok(h.room.action(999, hand.handNo, hand.actionSeq, { type: "fold" }));

  const seq = hand.actionSeq;
  assert.equal(h.room.action(first, 1, seq, { type: "call" }), null);
  const after = structuredClone(h.state.hand);
  for (let i = 0; i < 5; i++) assert.ok(h.room.action(first, 1, seq, { type: "call" }));
  assert.deepEqual(h.state.hand, after);
});

/** 상대 카드와 남은 덱만 바꿨을 때 내가 받는 데이터가 완전히 같아야 한다 */
function assertNoLeak(h: Harness, viewer: number): void {
  const mine = h.room.viewFor(viewer)!;
  const hand = h.state.hand!;
  const clone = structuredClone(h.state);
  const viewerId = clone.players.find((p) => p.userId === viewer)!.id;
  const visible = new Set([...hand.board, ...(hand.players.find((p) => p.id === viewerId)?.hole ?? [])]);
  const unused = fullDeck().filter((c) => !visible.has(c)).reverse();
  for (const p of clone.hand!.players) if (p.id !== viewerId) p.hole = [unused.shift()!, unused.shift()!];
  clone.hand!.deck = unused;
  const other = new Room(clone, { now: () => h.now, randomInt: () => 0 }).viewFor(viewer)!;
  assert.deepEqual(other, mine);
  for (const seat of mine.seats) if (seat.seat !== mine.you.seat) assert.equal(seat.cards, null);
}

test("쇼다운 전에는 상대·봇 카드가 화면 데이터와 이벤트에 없다", () => {
  const h = new Harness();
  h.join(1);
  h.join(2);
  h.room.addBots(2);
  h.drain();
  let checked = 0;
  for (let i = 0; i < 400 && h.state.handNo < 12; i++) {
    const hand = h.state.hand;
    if (hand && hand.street !== "complete") {
      assertNoLeak(h, 1);
      assertNoLeak(h, 2);
      for (const event of h.state.history) assert.ok(!["showdown", "pot"].includes(event.type));
      checked++;
      const seat = h.state.players.find((p) => p.seat === hand.toAct)!;
      if (seat.userId !== null) {
        h.passive();
        continue;
      }
    }
    h.step();
  }
  assert.ok(checked > 30, `확인 횟수 ${checked}`);
});

test("폴드로 끝난 핸드는 아무 카드도 공개하지 않는다", () => {
  const h = two();
  h.act({ type: "fold" });
  const view = h.room.viewFor(1)!;
  assert.deepEqual(view.result!.hands, []);
  assert.equal(view.seats.find((s) => s.seat !== view.you.seat)!.cards, null);
});

test("시간 초과: 타임뱅크를 쓴 뒤 체크 또는 폴드, 2번 연속이면 자리 비움", () => {
  const h = two();
  const first = h.turnUser();
  const player = h.room.playerByUser(first)!;
  h.advance(TIMING.actionMs + TIMING.timebankMaxMs - 1);
  assert.equal(h.state.hand!.street, "preflop");
  assert.equal(h.state.hand!.toAct, player.seat);
  h.advance(1);
  // 첫 행동은 콜이 필요하므로 폴드
  assert.equal(h.state.hand!.street, "complete");
  assert.equal(player.timebankMs, 0);
  assert.equal(player.sitOutSince, null);

  // 같은 사람이 다시 시간 초과하면 자리 비움
  for (let i = 0; i < 40 && player.sitOutSince === null; i++) {
    const hand = h.state.hand!;
    if (hand.street !== "complete" && hand.toAct !== player.seat) h.passive();
    else h.step();
  }
  assert.notEqual(player.sitOutSince, null);
  assert.equal(h.room.viewFor(first)!.you.sittingOut, true);
});

test("시간 초과: 체크할 수 있으면 체크", () => {
  const h = two();
  h.passive(); // 버튼 콜
  const bb = h.room.playerByUser(h.turnUser())!;
  h.advance(TIMING.actionMs + bb.timebankMs);
  assert.equal(h.state.hand!.street, "flop");
  assert.equal(h.state.hand!.players.every((p) => !p.folded), true);
});

test("타임뱅크는 초과한 만큼 줄고 핸드마다 조금 충전된다", () => {
  const h = two();
  const player = h.room.playerByUser(h.turnUser())!;
  h.advance(TIMING.actionMs + 10_000);
  h.act({ type: "fold" });
  assert.equal(player.timebankMs, TIMING.timebankMaxMs - 10_000);
  h.advance(TIMING.nextHandDelayMs);
  assert.equal(player.timebankMs, TIMING.timebankMaxMs - 10_000 + TIMING.timebankRechargeMs);
});

test("자리 비움: 복귀할 수 있고, 오래 비우면 내보내며 칩을 돌려준다", () => {
  const h = two();
  const player = h.room.playerByUser(1)!;
  player.sitOutSince = h.now;
  h.room.sitIn(1);
  assert.equal(player.sitOutSince, null);
  if (h.state.hand!.street !== "complete") h.act({ type: "fold" });
  player.sitOutSince = h.now;
  h.advance(TIMING.sitOutKickMs + 1);
  assert.equal(h.room.playerByUser(1), undefined);
  assert.ok(h.kicked.some((k) => k.userId === 1 && k.reason === "sitout"));
});

test("연결 끊김 후 30초 안에 돌아오면 카드·칩·차례가 그대로", () => {
  const h = two();
  const user = h.turnUser();
  const before = h.room.viewFor(user)!;
  h.room.disconnect(user);
  h.advance(TIMING.disconnectGraceMs - 5_000);
  // 저장본에서 복구해도 같은 상태 (Hibernation)
  const restored = new Room(JSON.parse(JSON.stringify(h.state)), { now: () => h.now, randomInt: () => 0 });
  restored.connect(user);
  const after = restored.viewFor(user)!;
  assert.deepEqual(after.you, before.you);
  assert.deepEqual(after.seats.map((s) => [s.stack, s.cards, s.bet]), before.seats.map((s) => [s.stack, s.cards, s.bet]));
  assert.deepEqual(after.turn, before.turn);
});

test("30초 넘게 끊기면 폴드 처리하고 칩을 돌려준다. 칩 총합 유지", () => {
  const h = two();
  const user = h.turnUser();
  h.act({ type: "raise", amount: 200 });
  h.room.disconnect(user);
  h.advance(TIMING.disconnectGraceMs + 60_000);
  assert.equal(h.room.playerByUser(user), undefined);
  assert.equal(h.cashedOut() + h.chipsOnTable(), 4000);
});

test("핸드 도중 나가기: 차례가 아니어도 폴드되고, 정산 후 칩 반환", () => {
  const h = new Harness();
  for (const id of [1, 2, 3]) h.join(id);
  h.advance(TIMING.firstHandDelayMs);
  const leaver = [1, 2, 3].find((u) => u !== h.turnUser() && h.state.hand!.players.some((p) => p.id === `u:${u}` && p.bet === 20))!;
  h.room.leave(leaver);
  h.drain();
  assert.ok(h.kicked.some((k) => k.userId === leaver));
  assert.equal(h.room.viewFor(leaver)?.you.legal ?? null, null);
  for (let i = 0; i < 20 && h.state.hand!.street !== "complete"; i++) h.passive();
  assert.equal(h.room.playerByUser(leaver), undefined);
  assert.equal(h.cashedOut() + h.chipsOnTable(), 6000);
  const out = h.outbox.find((m) => m.type === "cashout")!;
  assert.equal(out.type === "cashout" && out.chips, 1980);
});

test("폴드한 뒤 나가면 바로 반환하고 잃은 칩은 한 번만 기록", () => {
  const h = new Harness();
  for (const id of [1, 2, 3]) h.join(id);
  h.advance(TIMING.firstHandDelayMs);
  const raiser = h.turnUser();
  h.act({ type: "raise", amount: 100 });
  h.act({ type: "call" });
  const folder = h.turnUser();
  h.act({ type: "fold" }); // BB 20을 잃고 폴드
  h.room.leave(folder);
  h.drain();
  assert.equal(h.room.playerByUser(folder), undefined);
  for (let i = 0; i < 20 && h.state.hand!.street !== "complete"; i++) h.passive();
  const entries = h.outbox.flatMap((m) => (m.type === "report" ? m.report.players : []));
  assert.equal(entries.filter((e) => e.userId === folder).length, 1);
  assert.equal(entries.filter((e) => e.userId === raiser).length, 1);
  assert.equal(entries.reduce((sum, e) => sum + e.net, 0), 0);
  const keys = h.outbox.flatMap((m) => (m.type === "report" ? [m.report.key] : []));
  assert.equal(new Set(keys).size, keys.length);
});

test("AI 대전: 나가면 테이블이 끝나고 남은 칩만 반환", () => {
  const h = new Harness("ai");
  h.join(1);
  h.room.addBots(3);
  h.advance(TIMING.firstHandDelayMs);
  for (let i = 0; i < 50 && h.state.hand!.toAct !== h.room.playerByUser(1)!.seat; i++) h.step();
  const hp = h.state.hand!.players.find((p) => p.id === "u:1")!;
  const stack = hp.stack;
  h.room.leave(1);
  h.drain();
  assert.equal(h.state.closed, true);
  assert.equal(h.cashedOut(), stack);
  assert.equal(h.outbox.at(-1)!.type, "closed");
});

test("아무도 접속하지 않은 테이블은 정리하고 바이인을 돌려준다", () => {
  const h = new Harness();
  h.join(1, 2000, false);
  h.join(2, 2000, false);
  h.advance(TIMING.firstConnectGraceMs + 1);
  assert.equal(h.state.closed, true);
  assert.equal(h.cashedOut(), 4000);
});

test("칩을 다 잃어도 결과를 본 뒤에 내보낸다", () => {
  const h = new Harness("ai", { seed: 5 });
  h.join(1, 400);
  h.room.addBots(1);
  for (let i = 0; i < 2000 && !h.state.closed; i++) {
    const hand = h.state.hand;
    const me = h.room.playerByUser(1)!;
    if (hand && hand.street !== "complete" && hand.toAct === me.seat) {
      h.act(hand.players.find((p) => p.id === "u:1")!.stack ? { type: "allin" } : { type: "fold" });
      if (h.state.hand?.street === "complete" && me.stack === 0) {
        assert.ok(h.room.viewFor(1)!.result, "패배한 마지막 결과가 보여야 한다");
        break;
      }
    } else h.step();
  }
  if (h.room.playerByUser(1)?.stack === 0) {
    h.advance(TIMING.showdownDelayMs);
    assert.equal(h.state.closed, true);
    assert.ok(h.kicked.some((k) => k.reason === "busted"));
  }
});

test("방: 사람이 모여도 방장이 시작하기 전에는 카드를 돌리지 않는다", () => {
  const h = new Harness("room", { waiting: true });
  h.join(1);
  assert.ok(h.room.start(1), "혼자서는 시작할 수 없다");
  h.join(2);
  h.advance(10 * 60_000);
  assert.equal(h.state.handNo, 0);
  assert.ok(h.room.start(2), "방장이 아니면 시작할 수 없다");
  assert.equal(h.room.viewFor(1)!.room!.canStart, true);
  assert.equal(h.room.viewFor(2)!.room!.canStart, false);
  assert.equal(h.room.start(1), null);
  h.advance(TIMING.firstHandDelayMs);
  assert.equal(h.state.handNo, 1);
  assert.equal(h.room.viewFor(1)!.room!.waiting, false);
});

test("방: 방장만 AI를 넣고 빼며, 친구가 들어올 자리는 남는다", () => {
  const h = new Harness("room", { waiting: true });
  h.join(1);
  h.join(2);
  assert.ok(h.room.addBot(2));
  for (let i = 0; i < MAX_SEATS; i++) h.room.addBot(1);
  h.drain();
  assert.equal(h.state.players.length, MAX_SEATS - 1);
  assert.ok(h.room.addBot(1));
  assert.ok(h.room.removeBot(2));
  assert.equal(h.room.removeBot(1), null);
  assert.equal(h.state.players.length, MAX_SEATS - 2);
});

test("방: 혼자인 방장도 AI를 최대 수까지만 넣고, AI와 시작할 수 있다", () => {
  const h = new Harness("room", { waiting: true });
  h.join(1);
  for (let i = 0; i < MAX_SEATS; i++) h.room.addBot(1);
  assert.equal(h.state.players.length, 1 + ROOM.maxBots);
  assert.equal(h.room.start(1), null);
  h.advance(TIMING.firstHandDelayMs);
  assert.equal(h.state.handNo, 1);
});

test("방: 대기 중에 사람이 들어와 가득 차면 AI 하나를 빼서 자리를 남긴다", () => {
  const h = new Harness("room", { waiting: true });
  h.join(1);
  for (let i = 0; i < ROOM.maxBots; i++) h.room.addBot(1);
  h.join(2);
  assert.equal(h.state.players.length, MAX_SEATS - 1);
  assert.equal(h.state.players.filter((p) => p.userId !== null).length, 2);
});

test("방: 방장이 나가면 먼저 들어온 사람이 이어받고, 바뀐 방 정보를 알린다", () => {
  const h = new Harness("room", { waiting: true });
  for (const id of [1, 2, 3]) h.join(id);
  h.room.leave(1);
  h.drain();
  assert.equal(h.state.hostUserId, 2);
  assert.deepEqual(h.outbox.filter((m) => m.type === "room").at(-1), { type: "room", host: "user2", started: false, bots: 0 });
  assert.equal(h.room.start(2), null);
  h.drain();
  assert.deepEqual(h.outbox.filter((m) => m.type === "room").at(-1), { type: "room", host: "user2", started: true, bots: 0 });
});

test("방: 마지막 사람이 나가면 AI가 남아 있어도 방을 닫는다", () => {
  const h = new Harness("room", { waiting: true });
  h.join(1);
  h.room.addBot(1);
  h.room.leave(1);
  h.drain();
  assert.equal(h.state.closed, true);
  assert.equal(h.cashedOut(), 2000);
  assert.equal(h.outbox.at(-1)!.type, "closed");
});

test("점검 종료: 일반은 핸드가 끝난 뒤, 즉시 종료는 낸 칩까지 반환", () => {
  const soft = two();
  soft.room.close("maintenance", false);
  assert.equal(soft.state.closed, false);
  soft.act({ type: "fold" });
  assert.equal(soft.state.closed, true);
  assert.equal(soft.cashedOut(), 4000);

  const hard = two();
  hard.act({ type: "raise", amount: 500 });
  hard.room.close("closed", true);
  hard.drain();
  assert.equal(hard.cashedOut(), 4000);
});

test("콜 받지 못한 칩이 없으면 나가는 즉시 칩을 반환한다", () => {
  const h = new Harness();
  for (const id of [1, 2, 3]) h.join(id);
  h.advance(TIMING.firstHandDelayMs);
  const first = h.turnUser(); // 아직 한 푼도 안 냈다
  h.room.leave(first);
  h.drain();
  assert.equal(h.room.playerByUser(first), undefined);
  const out = h.outbox.find((m) => m.type === "cashout")!;
  assert.equal(out.type === "cashout" && out.chips, 2000);
  assert.equal(h.state.hand!.street, "preflop");
  for (let i = 0; i < 20 && h.state.hand!.street !== "complete"; i++) h.passive();
  assert.equal(h.cashedOut() + h.chipsOnTable(), 6000);
});
