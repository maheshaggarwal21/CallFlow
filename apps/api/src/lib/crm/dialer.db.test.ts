/** The progressive dialer's next-lead pick against a real Postgres. LOCAL ONLY (refuses any non-local host). */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pool from "../../db/pool";
import { assertLocalDb } from "./localDb";
import { claimLock } from "../../services/crm.service";
import { nextLead } from "../../services/agentive.service";

assertLocalDb(process.env.DATABASE_URL, "dialer.db.test");
let a: string, b: string;
let saved: unknown;

const clean = async () => {
  await pool.query("DELETE FROM agentive_calls WHERE phone10 LIKE '60000000%'");
  await pool.query("DELETE FROM leads WHERE source = 'dialer-test'");
  await pool.query("DELETE FROM crm_settings WHERE key LIKE 'dialer_user:%' AND key IN (SELECT 'dialer_user:' || id::text FROM employees WHERE email LIKE '%@dialer-test.local')");
  await pool.query("DELETE FROM employees WHERE email LIKE '%@dialer-test.local'");
};
const rep = async (n: string) => (await pool.query(`INSERT INTO employees (name, email, role, password_hash) VALUES ($1, $2, 'employee', 'x') RETURNING id`, [n, `${n}@dialer-test.local`])).rows[0].id as string;
const lead = async (p: string, status: string, o: { due?: string; assigned?: string; created?: string } = {}) => (await pool.query(
  `INSERT INTO leads (name, phone_raw, phone10, source, status, next_followup_at, assigned_to, created_at)
   VALUES ($1, $2, $2, 'dialer-test', $3, ${o.due ?? "NULL"}, $4, ${o.created ?? "NOW()"}) RETURNING id`, [`L${p}`, p, status, o.assigned ?? null])).rows[0].id as string;
const setUser = (id: string, v: object | null) => v === null
  ? pool.query("DELETE FROM crm_settings WHERE key = $1", [`dialer_user:${id}`])
  : pool.query(`INSERT INTO crm_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [`dialer_user:${id}`, JSON.stringify(v)]);
const setDialer = (v: object) => pool.query(
  `INSERT INTO crm_settings (key, value) VALUES ('dialer', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify({ enabled: true, start: "00:00", end: "23:59", ...v })]);

before(async () => {
  await clean();
  saved = (await pool.query("SELECT value FROM crm_settings WHERE key = 'dialer'")).rows[0]?.value;
  a = await rep("a"); b = await rep("b");
});
after(async () => {
  await clean();
  if (saved) await pool.query("UPDATE crm_settings SET value = $1 WHERE key = 'dialer'", [JSON.stringify(saved)]);
  else await pool.query("DELETE FROM crm_settings WHERE key = 'dialer'");
  await pool.end();
});

test("dialer: each lead takes the first slot it fits; overdue slot, status slots and their order", async () => {
  await pool.query("UPDATE leads SET status = 'dropped' WHERE source = 'dialer-test'");
  // all of rep a's, pool "mine", so the demo data can't get in the way
  const retryA = await lead("6000000001", "retry", { due: "NOW() - interval '1 hour'", assigned: a });
  const lateD = await lead("6000000002", "callback", { due: "NOW() - interval '2 hours'", assigned: a });   // overdue AND a D
  const soonG = await lead("6000000003", "callback", { due: "NOW() + interval '5 minutes'", assigned: a }); // due, not late
  const fresh = await lead("6000000004", "new", { assigned: a });
  await pool.query("UPDATE leads SET current_code = 'A' WHERE id = $1", [retryA]);
  await pool.query("UPDATE leads SET current_code = 'D' WHERE id = $1", [lateD]);
  await pool.query("UPDATE leads SET current_code = 'G' WHERE id = $1", [soonG]);
  const sequence = async (cfg: object) => {
    await setDialer({ pool: "mine", ...cfg });
    await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL WHERE source = 'dialer-test'");
    const got: string[] = [];
    for (let i = 0; i < 6; i++) { const r = await nextLead({ sub: a }, got); if (!r.lead) break; got.push(r.lead.id); }
    return got;
  };
  // overdue first, then Interested, Talk to later, Non Serious, New, Not picked
  assert.deepEqual(await sequence({ slots: ["overdue", "G", "D", "E", "Z", "A", null, null, null, null] }), [lateD, soonG, fresh, retryA]);
  // the position is the order: Not picked first, New second, Talk to later third (the late D has no overdue slot now), Interested last
  assert.deepEqual(await sequence({ slots: ["A", "Z", "D", "G", null, null, null, null, null, null] }), [retryA, fresh, lateD, soonG]);
  // a status in no slot is never called
  assert.deepEqual(await sequence({ slots: ["Z", null, null, null, null, null, null, null, null, null] }), [fresh]);
  assert.deepEqual(await sequence({ slots: ["overdue", null, null, null, null, null, null, null, null, null] }), [lateD]);
  assert.deepEqual(await sequence({ slots: [null, null, null, null, null, null, null, null, null, null] }), []);
  // a closed lead that carries the code Z (the old "unused" code) is not a new lead: the Z position never serves it
  const closedZ = await lead("6000000006", "dnc", { assigned: a });
  await pool.query("UPDATE leads SET current_code = 'Z' WHERE id = $1", [closedZ]);
  assert.ok(!(await sequence({ slots: ["Z", "A", null, null, null, null, null, null, null, null] })).includes(closedZ));
  // a closed lead (code I, status dnc) is called only when its code sits in a slot
  const closedI = await lead("6000000005", "dnc", { assigned: a });
  await pool.query("UPDATE leads SET current_code = 'I' WHERE id = $1", [closedI]);
  assert.ok(!(await sequence({ slots: ["Z", "A", null, null, null, null, null, null, null, null] })).includes(closedI));
  assert.deepEqual(await sequence({ slots: ["I", "Z", null, null, null, null, null, null, null, null] }), [closedI, fresh]);
});

test("dialer: pool 'old' serves the leads that arrived in the N days before the day it was set, from any owner", async () => {
  await pool.query("UPDATE leads SET status = 'dropped' WHERE source = 'dialer-test'");
  // set 400 days ago, looking back 5 days: the window is 405 to 400 days ago
  const since = new Date(Date.now() - 400 * 86_400_000).toISOString();
  const inWindowOfB = await lead("6000000011", "new", { assigned: b, created: "NOW() - interval '402 days'" });
  const beforeWindow = await lead("6000000012", "new", { assigned: b, created: "NOW() - interval '410 days'" });
  const afterSet = await lead("6000000013", "new", { assigned: a, created: "NOW() - interval '395 days'" });   // arrived after it was set: not in it
  const ownRecent = await lead("6000000014", "new", { assigned: a });                                          // a's own, new: not in it
  const z = ["Z", null, null, null, null, null, null, null, null, null];
  const pick = async (cfg: object, who = a) => {
    await setDialer({ slots: z, pool: "old", old_days: 5, old_since: since, ...cfg });
    await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL WHERE source = 'dialer-test'");
    return (await nextLead({ sub: who }, [])).lead?.id;
  };
  assert.equal(await pick({}), inWindowOfB);                    // b's lead, offered to a
  assert.equal(await pick({}, b), inWindowOfB);                 // and to b: first come
  assert.equal(await pick({ old_days: 12 }), inWindowOfB);      // a wider window still has it; the 410-day-old one is 10 days before the window's far edge
  assert.ok([inWindowOfB, beforeWindow].includes((await pick({ old_days: 12 })) as string));
  assert.notEqual(await pick({ old_days: 5 }), afterSet);
  assert.notEqual(await pick({ old_days: 5 }), ownRecent);
  assert.notEqual(await pick({ old_days: 5 }), beforeWindow);
  await setDialer({ slots: z, pool: "mine" });
  await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL WHERE source = 'dialer-test'");
  assert.equal((await nextLead({ sub: a }, [])).lead?.id, ownRecent);                                         // pool "mine" still works
});

test("dialer: a rep's own settings beat the everyone settings; reset returns to everyone", async () => {
  await pool.query("UPDATE leads SET status = 'dropped' WHERE source = 'dialer-test'");
  const fresh = await lead("6000000021", "new", { assigned: a });
  const retry = await lead("6000000022", "retry", { due: "NOW() - interval '1 hour'", assigned: a });
  await pool.query("UPDATE leads SET current_code = 'A' WHERE id = $1", [retry]);
  const base = { enabled: true, start: "00:00", end: "23:59", pool: "mine" };
  const pick = async () => { await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL WHERE source = 'dialer-test'"); return (await nextLead({ sub: a }, [])).lead?.id; };
  await setDialer({ ...base, slots: ["Z", null, null, null, null, null, null, null, null, null] });
  assert.equal(await pick(), fresh);                                                                  // everyone: New only
  await setUser(a, { slots: ["A", null, null, null, null, null, null, null, null, null] });
  assert.equal(await pick(), retry);                                                                  // rep a: Not picked only
  await setUser(a, null);
  assert.equal(await pick(), fresh);                                                                  // back to everyone
});

test("dialer: a number rung in the last minutes is not served again (the gap), and the claim is the rep's", async () => {
  await pool.query("UPDATE leads SET status = 'dropped' WHERE source = 'dialer-test'");
  const called = await lead("6000000031", "new", { assigned: a });
  const other = await lead("6000000032", "new", { assigned: a, created: "NOW() - interval '1 day'" });
  await pool.query("INSERT INTO agentive_calls (lead_id, employee_id, member_id, phone10, state) VALUES ($1, $2, 1, '6000000031', 'ended')", [called, a]);
  const z = ["Z", null, null, null, null, null, null, null, null, null];
  await setDialer({ pool: "mine", slots: z, min_gap_min: 30 });
  await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL WHERE source = 'dialer-test'");
  assert.equal((await nextLead({ sub: a }, [])).lead?.id, other);                    // the one just rung is skipped
  assert.equal((await pool.query("SELECT locked_by FROM leads WHERE id = $1", [other])).rows[0].locked_by, a);
  assert.equal((await nextLead({ sub: b }, [])).lead, null);                         // b is not served a's lead (pool "mine")
});

test("dialer: off, outside hours and over the hourly cap refuse; no_hours_limit ignores the hours", async () => {
  await setDialer({ enabled: false });
  await assert.rejects(nextLead({ sub: a }, []), /switched off/);
  await setDialer({ start: "00:00", end: "00:01" });
  await assert.rejects(nextLead({ sub: a }, []), /Dialer hours/);
  await setDialer({ start: "00:00", end: "00:01", no_hours_limit: true });
  await assert.doesNotReject(nextLead({ sub: a }, []));
  await setDialer({ max_per_hour: 1 });
  await assert.rejects(nextLead({ sub: a }, []), /this hour/);
});
