import test from "node:test";
import assert from "node:assert/strict";
import { dayOf, nextMidnight, weekStartOf } from "../worker/records.ts";

const at = (iso: string) => Date.parse(iso);

test("날짜 경계는 한국 시간", () => {
  assert.equal(dayOf(at("2026-11-26T14:59:59Z")), "2026-11-26");
  assert.equal(dayOf(at("2026-11-26T15:00:00Z")), "2026-11-27");
  assert.equal(nextMidnight(at("2026-11-26T14:00:00Z")), at("2026-11-26T15:00:00Z"));
  assert.equal(nextMidnight(at("2026-11-26T15:00:00Z")), at("2026-11-27T15:00:00Z"));
});

test("한 주는 월요일부터", () => {
  assert.equal(weekStartOf(at("2026-11-27T03:00:00Z")), "2026-11-23"); // 금요일
  assert.equal(weekStartOf(at("2026-11-22T14:00:00Z")), "2026-11-16"); // 일요일 밤
  assert.equal(weekStartOf(at("2026-11-22T15:00:00Z")), "2026-11-23"); // 월요일 0시
});
