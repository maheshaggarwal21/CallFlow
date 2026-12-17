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

// Sat 19 Dec / Sun 20 Dec / Mon 21 Dec 2026, IST
test("work from home is open all day on Sunday (IST)", () => {
  assert.equal(wfhOpen(new Date("2026-12-19T03:30:00Z")), false); // Sat 09:00
  assert.equal(wfhOpen(new Date("2026-12-19T18:29:00Z")), true);  // Sat 23:59 (evening)
  assert.equal(wfhOpen(new Date("2026-12-19T18:30:00Z")), true);  // Sun 00:00
  assert.equal(wfhOpen(new Date("2026-12-20T03:30:00Z")), true);  // Sun 09:00
  assert.equal(wfhOpen(new Date("2026-12-20T18:29:00Z")), true);  // Sun 23:59
  assert.equal(wfhOpen(new Date("2026-12-20T18:30:00Z")), false); // Mon 00:00
  assert.equal(wfhOpen(new Date("2026-12-21T03:30:00Z")), false); // Mon 09:00
});

test("a home login lasts until midnight IST", () => {
  assert.equal(secsToIstMidnight(new Date("2026-12-01T12:00:00Z")), 6.5 * 3600);
  assert.equal(secsToIstMidnight(new Date("2026-12-01T18:29:00Z")), 60);
});
