import { test } from "node:test";
import assert from "node:assert/strict";
import { secsToIstMidnight, wfhOpen } from "./wfh";

// 17:29 / 17:30 / 23:59 / 00:00 / 09:00 IST, written in UTC (IST = UTC + 5:30)
test("work from home opens at 5:30 pm IST and closes at midnight IST", () => {
  assert.equal(wfhOpen(new Date("2026-12-01T11:59:00Z")), false);
  assert.equal(wfhOpen(new Date("2026-12-01T12:00:00Z")), true);
  assert.equal(wfhOpen(new Date("2026-12-01T18:29:00Z")), true);
  assert.equal(wfhOpen(new Date("2026-12-01T18:30:00Z")), false);
  assert.equal(wfhOpen(new Date("2026-12-02T03:30:00Z")), false);
});

test("a home login lasts until midnight IST", () => {
  assert.equal(secsToIstMidnight(new Date("2026-12-01T12:00:00Z")), 6.5 * 3600);
  assert.equal(secsToIstMidnight(new Date("2026-12-01T18:29:00Z")), 60);
});
