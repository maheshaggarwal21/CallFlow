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
