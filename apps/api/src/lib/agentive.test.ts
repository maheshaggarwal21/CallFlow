import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "crypto";
import { stateOf, verifySignature } from "./agentive";

const SECRET = "x".repeat(40);
const body = Buffer.from('{"id":"evt_1","type":"click_to_call.ended"}');
const sign = (t: number, raw = body, secret = SECRET) => `t=${t},v2=${createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex")}`;
const now = 1_800_000_000;

test("webhook signature: a correct one passes", () => {
  assert.equal(verifySignature(sign(now), body, SECRET, now), true);
  assert.equal(verifySignature(sign(now - 299), body, SECRET, now), true);
});

test("webhook signature: wrong, stale, missing, tampered or weak key fails", () => {
  assert.equal(verifySignature(sign(now, body, "y".repeat(40)), body, SECRET, now), false); // other secret
  assert.equal(verifySignature(sign(now - 301), body, SECRET, now), false);                  // older than 300 s
  assert.equal(verifySignature(undefined, body, SECRET, now), false);                         // no header
  assert.equal(verifySignature(sign(now), Buffer.from(body.toString() + " "), SECRET, now), false); // body changed
  assert.equal(verifySignature(sign(now, body, ""), body, "", now), false);                   // empty secret never verifies
  assert.equal(verifySignature("t=abc,v2=00", body, SECRET, now), false);
});

test("call state from Agentive's object", () => {
  assert.equal(stateOf({ state: "member_ringing", active: true }), "member_ringing");
  assert.equal(stateOf({ state: "in_progress", active: true, on_hold: true }), "held");
  assert.equal(stateOf({ state: "completed", active: false, outcome: "completed" }), "ended");
  assert.equal(stateOf({ state: "member_no_answer", outcome: "member_no_answer" }), "ended");
});

import { DEFAULT_DIALER, dialerBlock, withLegacySlots } from "./agentive";
test("dialerBlock: off, hours (IST) and the hourly and daily caps", () => {
  const on = { ...DEFAULT_DIALER, enabled: true, max_per_hour: 55, max_per_day: 280 };
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 22, h, m) - 330 * 60_000); // IST wall time on 22 Dec
  assert.match(dialerBlock(DEFAULT_DIALER, at(12), 0, 0) ?? "", /switched off/);
  assert.equal(dialerBlock(on, at(12), 0, 0), null);
  assert.equal(dialerBlock(on, at(9, 0), 0, 0), null);
  assert.match(dialerBlock(on, at(8, 59), 0, 0) ?? "", /hours/);
  assert.match(dialerBlock(on, at(21, 0), 0, 0) ?? "", /hours/);
  assert.match(dialerBlock(on, at(12), 55, 0) ?? "", /this hour/);
  assert.match(dialerBlock(on, at(12), 0, 280) ?? "", /today/);
  assert.equal(dialerBlock({ ...on, max_per_hour: null, max_per_day: null }, at(12), 999, 9999), null); // no limit of ours
  assert.equal(dialerBlock({ ...on, no_hours_limit: true }, at(3), 0, 0), null);   // the hours switch is off: 3 am is fine
  assert.match(dialerBlock({ ...on, no_hours_limit: true }, at(3), 55, 0) ?? "", /this hour/); // the caps still apply
});

test("withLegacySlots: a row saved with serve_codes keeps those codes (and so its exclusions); a row with slots is left alone", () => {
  const old = withLegacySlots<{ serve_codes: string[]; slots?: unknown[] }>({ serve_codes: ["A", "G", "I"] });
  assert.deepEqual(old.slots, ["overdue", "A", "G", "I", null, null, null, null, null, null]);
  assert.equal(old.slots?.length, 10);
  const keep = { slots: ["Z", null, null, null, null, null, null, null, null, null], serve_codes: ["A"] };
  assert.equal(withLegacySlots(keep), keep);
  assert.equal((withLegacySlots({ serve_codes: null }) as { slots?: unknown }).slots, undefined);   // null = the defaults
  assert.equal((withLegacySlots({}) as { slots?: unknown }).slots, undefined);
});
