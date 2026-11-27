import test from "node:test";
import assert from "node:assert/strict";
import { handName, scoreHand } from "../shared/evaluator.ts";
import { BUYIN_MAX_BB, CHAT, ROOM, TIMING } from "../shared/rules.ts";
import { Room, createRoomState } from "../worker/room.ts";
import { HAND_RANKS } from "../web/hand-ranks.ts";
import { BOARD, HERO, STEPS, TIE, VILLAIN } from "../web/tutorial-data.ts";
import { seeded } from "./helpers.ts";
import { Harness } from "./room-harness.ts";

function watched(): Harness {
  const h = new Harness();
  h.join(1);
  h.join(2);
  assert.equal(h.room.allowWatcher(9), true);
  assert.equal(h.room.watcherConnect(9), true);
  h.drain();
  h.advance(TIMING.firstHandDelayMs);
  return h;
}

test("관전자는 모두의 패를 보지만 덱은 받지 않고 행동할 수 없다", () => {
  const h = watched();
  const view = h.room.watchViewFor(9)!;
  assert.equal(view.you, null);
  for (const seat of view.seats) {
    assert.deepEqual(seat.cards, h.state.hand!.players.find((p) => p.seat === seat.seat)!.hole);
  }
  assert.ok(!JSON.stringify(view).includes('"deck"'));
  assert.deepEqual([view.room!.canStart, view.room!.canAddBot, view.room!.canRemoveBot], [false, false, false]);
  const hand = h.state.hand!;
  assert.ok(h.room.action(9, hand.handNo, hand.actionSeq, { type: "fold" }));
  assert.ok(h.room.start(9));
});

test("폴드한 사람의 패도 관전자에게는 보이고, 플레이어에게는 계속 가려진다", () => {
  const h = watched();
  const folder = h.turnUser();
  const seat = h.room.playerByUser(folder)!.seat;
  h.act({ type: "fold" });
  assert.equal(h.room.watchViewFor(9)!.seats.find((s) => s.seat === seat)!.cards!.length, 2);
  assert.equal(h.room.viewFor(folder === 1 ? 2 : 1)!.seats.find((s) => s.seat === seat)!.cards, null);
});

test("허가받지 않았거나 앉아 있는 사람은 관전 화면을 받을 수 없다", () => {
  const h = watched();
  assert.equal(h.room.watchViewFor(8), null);
  assert.equal(h.room.watcherConnect(8), false);
  assert.equal(h.room.allowWatcher(1), false);
  assert.equal(h.room.watchViewFor(1), null);
});

test("AI 대전은 관전할 수 없다", () => {
  const h = new Harness("ai");
  h.join(1);
  assert.equal(h.room.allowWatcher(9), false);
});

test("관전자가 방에 앉으면 관전이 끝난다", () => {
  const h = watched();
  h.room.addHuman({ userId: 9, seatId: "s9", name: "user9", chips: 2000 });
  const out = h.drain();
  assert.deepEqual(out.dismissed, [{ userId: 9, reason: "joined" }]);
  assert.equal(h.room.watchViewFor(9), null);
});

test("플레이어에게 연결 중인 관전자 수를 알리고, 정원을 넘으면 받지 않는다", () => {
  const h = watched();
  assert.equal(h.room.viewFor(1)!.room!.spectators, 1);
  h.room.watcherDisconnect(9);
  assert.equal(h.room.viewFor(1)!.room!.spectators, 0);
  for (let id = 100; id < 100 + ROOM.maxSpectators; id++) {
    assert.ok(h.room.allowWatcher(id));
    assert.ok(h.room.watcherConnect(id));
  }
  assert.equal(h.room.allowWatcher(200), false);
  assert.equal(h.room.watcherConnect(9), false);
});

test("방이 닫히면 관전자도 내보낸다. 관전자만으로는 방이 유지되지 않는다", () => {
  const h = watched();
  h.room.leave(1);
  h.drain();
  h.room.leave(2);
  const out = h.drain();
  assert.equal(h.state.closed, true);
  assert.deepEqual(out.dismissed.map((d) => d.userId), [9]);
});

test("예전에 저장한 방 상태(관전·제한 시간 정보 없음)도 그대로 동작한다", () => {
  const h = new Harness();
  h.join(1);
  assert.equal(h.state.watchers, undefined);
  assert.equal(h.room.viewFor(1)!.room!.spectators, 0);
  assert.equal(h.room.viewFor(1)!.room!.turnSeconds, TIMING.actionMs / 1000);
});

for (const seconds of ROOM.turnSecondsOptions) {
  test(`방의 차례 제한 시간 ${seconds}초를 적용한다`, () => {
    let now = 1_000;
    const room = new Room(
      createRoomState({
        id: "t", mode: "room", level: 0, difficulty: "normal",
        room: { title: "방", locked: false, hostUserId: 1, turnSeconds: seconds },
      }),
      { now: () => now, randomInt: seeded(1) },
    );
    for (const id of [1, 2]) {
      room.addHuman({ userId: id, seatId: `s${id}`, name: `u${id}`, chips: 2000 });
      room.connect(id);
    }
    assert.equal(room.start(1), null);
    now += TIMING.firstHandDelayMs;
    room.tick();
    const turn = room.state.turn!;
    assert.equal(turn.baseDeadline - turn.startedAt, seconds * 1000);
    assert.equal(turn.deadline - turn.baseDeadline, TIMING.timebankMaxMs);
    assert.equal(room.viewFor(1)!.room!.turnSeconds, seconds);
  });
}

test("족보표의 예시 카드는 적힌 이름과 같고, 위에서부터 강한 순서다", () => {
  const scores = HAND_RANKS.map((r) => {
    assert.equal(handName(scoreHand(r.cards)), r.name);
    return scoreHand(r.cards);
  });
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  assert.equal(new Set(HAND_RANKS.map((r) => r.name)).size, 10);
});

test("튜토리얼: 연습 판의 설명과 퀴즈 정답이 실제 판정과 같다", () => {
  assert.equal(handName(scoreHand([...HERO, ...BOARD])), "플러시");
  assert.equal(handName(scoreHand([...VILLAIN, ...BOARD])), "원페어");
  assert.equal(new Set([...HERO, ...VILLAIN, ...BOARD]).size, 9);
  for (const step of STEPS) {
    if (step.kind === "practice") assert.ok(step.choices.some((c) => c.ok), step.title);
    if (step.kind !== "quiz") continue;
    const scores = step.hands.map((x) => scoreHand([...x.cards, ...step.board]));
    const best = Math.max(...scores);
    const winner = scores.filter((s) => s === best).length > 1 ? TIE : scores.indexOf(best);
    assert.equal(winner, step.answer, step.title);
    const all = [...step.board, ...step.hands.flatMap((x) => x.cards)];
    assert.equal(new Set(all).size, all.length, step.title);
  }
});

test("딴 칩은 결과에서는 보이고, 다음 판에는 바이인까지만 들고 간다. 칩 총합 유지", () => {
  const h = new Harness();
  h.join(1, 2000);
  h.join(2, 1000);
  h.advance(TIMING.firstHandDelayMs);
  const loser = h.turnUser();
  const winner = loser === 1 ? 2 : 1;
  const buyin = winner === 1 ? 2000 : 1000;
  h.act({ type: "fold" });
  const player = h.room.playerByUser(winner)!;
  assert.ok(player.stack > buyin, "결과 화면에서는 딴 칩이 보인다");
  const excess = player.stack - buyin;
  h.advance(TIMING.nextHandDelayMs);
  assert.equal(h.state.handNo, 2);
  assert.equal(h.state.hand!.players.find((p) => p.id === player.id)!.startStack, buyin);
  assert.equal(h.room.viewFor(winner)!.you!.banked, excess);
  assert.equal(h.room.viewFor(loser)!.you!.banked, 0);
  assert.deepEqual(
    h.outbox.filter((m) => m.type === "excess"),
    [{ type: "excess", seatId: player.seatId, chips: excess, handNo: 2 }],
  );
  h.room.close("closed", true);
  h.drain();
  assert.equal(h.cashedOut(), 3000);
});

test("여러 판을 진행해도 누구도 바이인보다 많은 칩으로 시작하지 않는다", () => {
  const h = new Harness("ai", { seed: 11 });
  h.join(1, 1200);
  h.room.addBots(3);
  const full = 20 * BUYIN_MAX_BB;
  let checked = 0;
  for (let i = 0; i < 3000 && !h.state.closed && h.state.handNo < 30; i++) {
    const hand = h.state.hand;
    if (hand && hand.street !== "complete") {
      for (const p of hand.players) assert.ok(p.startStack <= (p.id === "u:1" ? 1200 : full), p.id + " " + p.startStack);
      checked++;
      if (hand.toAct === h.room.playerByUser(1)!.seat) {
        h.act({ type: "fold" });
        continue;
      }
    }
    h.step();
  }
  assert.ok(checked > 20);
});

test("채팅: 플레이어의 말은 모두에게, 관전자의 말은 관전자에게만", () => {
  const h = watched();
  assert.equal(h.room.chat(1, "안녕"), null);
  assert.equal(h.room.chat(9, "1번 패 좋네", true), null);
  assert.deepEqual(h.drain().chats.map((c) => [c.text, c.spectator]), [["안녕", false], ["1번 패 좋네", true]]);
  assert.deepEqual(h.room.chatLog(false).map((c) => c.text), ["안녕"]);
  assert.deepEqual(h.room.chatLog(true).map((c) => c.text), ["안녕", "1번 패 좋네"]);
  // 관전자가 플레이어인 척하거나, 남이 관전자인 척할 수 없다
  assert.ok(h.room.chat(9, "속임", false));
  assert.ok(h.room.chat(1, "속임", true));
  assert.ok(h.room.chat(777, "속임", true));
});

test("채팅: 판 중간에 들어온 사람은 그 판이 끝난 뒤부터 말할 수 있다", () => {
  const h = watched();
  h.join(9);
  assert.match(h.room.chat(9, "1번은 에이스 두 장") ?? "", /다음 판/);
  h.act({ type: "fold" });
  assert.equal(h.room.chat(9, "반가워요"), null);
});

test("채팅: 길이·빈 말·연속 전송을 막고 제어 문자를 지운다", () => {
  const h = two();
  assert.ok(h.room.chat(1, "   "));
  assert.ok(h.room.chat(1, 5));
  assert.ok(h.room.chat(1, "가".repeat(CHAT.maxLength + 1)));
  assert.equal(h.room.chat(1, "줄\n바꿈‮ 뒤집기\u0000"), null);
  assert.equal(h.room.chatLog(false)[0]!.text, "줄 바꿈 뒤집기");
  assert.ok(h.room.chat(1, "또"));
  h.now += CHAT.cooldownMs;
  assert.equal(h.room.chat(1, "또"), null);
});

test("채팅: 관전자가 많이 말해도 플레이어 대화 기록은 밀려나지 않는다", () => {
  const h = watched();
  h.room.chat(1, "남아야 하는 말");
  for (let i = 0; i < CHAT.historySize + 5; i++) {
    h.now += CHAT.cooldownMs;
    assert.equal(h.room.chat(9, `관전 ${i}`, true), null);
  }
  assert.deepEqual(h.room.chatLog(false).map((c) => c.text), ["남아야 하는 말"]);
  assert.equal(h.room.chatLog(true).length, CHAT.historySize + 1);
});

test("채팅: AI 대전에서는 쓰지 않는다", () => {
  const h = new Harness("ai");
  h.join(1);
  assert.ok(h.room.chat(1, "안녕"));
});

function two(): Harness {
  const h = new Harness();
  h.join(1);
  h.join(2);
  h.advance(TIMING.firstHandDelayMs);
  return h;
}
