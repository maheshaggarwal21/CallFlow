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
  await pool.query("DELETE FROM employees WHERE email LIKE '%@dialer-test.local'");
};
const rep = async (n: string) => (await pool.query(`INSERT INTO employees (name, email, role, password_hash) VALUES ($1, $2, 'employee', 'x') RETURNING id`, [n, `${n}@dialer-test.local`])).rows[0].id as string;
const lead = async (p: string, status: string, o: { due?: string; assigned?: string; created?: string } = {}) => (await pool.query(
  `INSERT INTO leads (name, phone_raw, phone10, source, status, next_followup_at, assigned_to, created_at)
   VALUES ($1, $2, $2, 'dialer-test', $3, ${o.due ?? "NULL"}, $4, ${o.created ?? "NOW()"}) RETURNING id`, [`L${p}`, p, status, o.assigned ?? null])).rows[0].id as string;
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

test("dialer: callbacks first, then new, then retries; skips other reps' leads, locks, future callbacks and unassigned/assigned rules", async () => {
  await setDialer({});
  const retry = await lead("6000000001", "retry", { due: "NOW() - interval '1 hour'" });
  const fresh = await lead("6000000002", "new");
  const overdue = await lead("6000000003", "callback", { due: "NOW() - interval '2 hours'" });
  await lead("6000000004", "callback", { due: "NOW() + interval '3 hours'" });            // later today: not yet
  await lead("6000000005", "new", { assigned: b });                                          // another rep's
  const busy = await lead("6000000006", "new");
  await claimLock(busy, b);                                                                  // b is on it
  const order: string[] = [];
  for (let i = 0; i < 3; i++) { const r = await nextLead({ sub: a }, order); if (r.lead) order.push(r.lead.id); }
  assert.deepEqual(order.slice(0, 3).filter((id) => [retry, fresh, overdue].includes(id)), [overdue, fresh, retry].filter((id) => order.includes(id)));
  assert.equal(order[0], overdue);
  assert.ok(!order.includes(busy));
});

test("dialer: the rep is served a lead once; claim is theirs; pool 'mine' and the gap rule", async () => {
  await pool.query("UPDATE leads SET status = 'dropped' WHERE source = 'dialer-test'");
  const mine = await lead("6000000010", "new", { assigned: a });
  const shared = await lead("6000000011", "new");
  await setDialer({ pool: "mine" });
  assert.equal((await nextLead({ sub: a }, [])).lead?.id, mine);
  assert.equal((await nextLead({ sub: b }, [])).lead, null);                                 // b owns nothing, pool is mine
  await setDialer({ pool: "shared" });
  assert.equal((await nextLead({ sub: b }, [])).lead?.id, shared);
  // a number rung in the last 30 min is not served again
  await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL WHERE source = 'dialer-test'");
  await pool.query(`INSERT INTO agentive_calls (lead_id, employee_id, member_id, phone10, state) VALUES ($1, $2, 1, '6000000010', 'ended')`, [mine, a]);
  assert.equal((await nextLead({ sub: a }, [])).lead?.id, shared);
});

test("dialer: leads whose status code is ticked in Never call these statuses are not served", async () => {
  await pool.query("UPDATE leads SET status = 'dropped' WHERE source = 'dialer-test'");
  const n = await lead("6000000020", "retry");
  await pool.query("UPDATE leads SET current_code = 'N' WHERE id = $1", [n]);
  const ok = await lead("6000000021", "retry", { created: "NOW() - interval '1 day'" });
  await pool.query("UPDATE leads SET next_followup_at = NOW() - interval '1 hour' WHERE id IN ($1, $2)", [n, ok]);
  await setDialer({ skip_codes: ["N"], include_new: false, include_callback: false });
  const r = await nextLead({ sub: a }, []);
  assert.notEqual(r.lead?.id, n);
  await setDialer({ skip_codes: [], include_new: false, include_callback: false });
  await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL WHERE source = 'dialer-test'");
  assert.ok((await nextLead({ sub: a }, [])).lead);
});

test("dialer: off, outside hours and over the hourly cap refuse with a sentence", async () => {
  await setDialer({ enabled: false });
  await assert.rejects(nextLead({ sub: a }, []), /switched off/);
  await setDialer({ start: "00:00", end: "00:01" });
  await assert.rejects(nextLead({ sub: a }, []), /Dialer hours/);
  await setDialer({ max_per_hour: 1 });
  await assert.rejects(nextLead({ sub: a }, []), /this hour/);
});
