import { legalActions } from "../shared/engine.ts";
import type { Difficulty, TableMode } from "../shared/protocol.ts";
import { Room, createRoomState, type Outbox, type Output } from "../worker/room.ts";
import { seeded } from "./helpers.ts";

/** 가짜 시계와 시드 난수로 Room을 돌린다 */
export class Harness {
  now = 1_000_000;
  room: Room;
  outbox: Outbox[] = [];
  kicked: Output["kicked"] = [];

  /** 방 모드는 방장(1번)이 이미 시작한 상태가 기본. waiting: true면 시작 전 대기실 */
  constructor(mode: TableMode = "room", opts: { level?: number; seed?: number; difficulty?: Difficulty; waiting?: boolean } = {}) {
    const room = mode === "room" ? { title: "시험 방", locked: false, hostUserId: 1 } : undefined;
    this.room = new Room(
      createRoomState({ id: "t1", mode, level: opts.level ?? 0, difficulty: opts.difficulty ?? "normal", room }),
      { now: () => this.now, randomInt: seeded(opts.seed ?? 3) },
    );
    if (room && !opts.waiting) this.state.waiting = false;
  }

  get state() {
    return this.room.state;
  }

  join(userId: number, chips = 2000, connect = true): void {
    const added = this.room.addHuman({ userId, seatId: `s${userId}-${this.now}`, name: `user${userId}`, chips });
    if (!added) throw new Error("착석 실패");
    if (connect) this.room.connect(userId);
    this.drain();
  }

  drain(): Output {
    const out = this.room.takeOutput();
    this.kicked.push(...out.kicked);
    this.outbox.push(...this.state.outbox.splice(0));
    return out;
  }

  /** 시간을 흘리며 예정된 일을 순서대로 처리 */
  advance(ms: number): void {
    const until = this.now + ms;
    for (let i = 0; ; i++) {
      if (i > 10_000) throw new Error("tick이 끝나지 않습니다");
      const wake = this.room.nextWakeAt();
      if (wake === null || wake > until) break;
      this.now = Math.max(this.now, wake);
      this.room.tick();
      this.drain();
    }
    this.now = until;
  }

  /** 다음 예정 시각까지 한 단계 */
  step(): boolean {
    const wake = this.room.nextWakeAt();
    if (wake === null) return false;
    this.advance(Math.max(0, wake - this.now));
    return true;
  }

  userAt(seat: number): number {
    return this.state.players.find((p) => p.seat === seat)!.userId!;
  }

  /** 차례인 사람 */
  turnUser(): number {
    return this.userAt(this.state.hand!.toAct!);
  }

  act(action: object, userId = this.turnUser()): string | null {
    const hand = this.state.hand!;
    const error = this.room.action(userId, hand.handNo, hand.actionSeq, action);
    this.drain();
    return error;
  }

  /** 체크할 수 있으면 체크, 아니면 콜 */
  passive(): string | null {
    return this.act(legalActions(this.state.hand!)!.canCheck ? { type: "check" } : { type: "call" });
  }

  /** 테이블 위 칩 + 반환된 칩 */
  chipsOnTable(): number {
    return this.state.players.reduce((sum, p) => sum + p.stack, 0);
  }

  cashedOut(): number {
    return this.outbox.reduce((sum, m) => sum + (m.type === "cashout" || m.type === "excess" ? m.chips : 0), 0);
  }
}
