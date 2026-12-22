/** The inbound-call lead lookup against a real Postgres. LOCAL ONLY (refuses any non-local host). */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pool from "../../db/pool";
import { assertLocalDb } from "./localDb";
import { inboundLead } from "../../services/agentive.service";

assertLocalDb(process.env.DATABASE_URL, "inbound.db.test");
const clean = () => pool.query("DELETE FROM leads WHERE phone10 IN ('6000000031','6000000032')");
before(clean);
after(async () => { await clean(); await pool.end(); });

test("inbound: finds an existing lead by any spelling of the number, never creates unless asked, and never makes two", async () => {
  await pool.query("INSERT INTO leads (name, phone_raw, phone10, source) VALUES ('Known', '6000000031', '6000000031', 'test')");
  const a = await inboundLead("916000000031", false);          // the panel says 91 + number
  assert.equal(a.lead?.name, "Known");
  assert.equal(a.created, false);
  const none = await inboundLead("+91 60000 00032", false);
  assert.equal(none.lead, null);                                 // not created without the rep's click
  const [x, y] = await Promise.all([inboundLead("6000000032", true), inboundLead("6000000032", true)]);
  assert.ok(x.lead && y.lead && x.lead.id === y.lead.id);
  assert.equal([x, y].filter((r) => r.created).length, 1);       // exactly one made it
  assert.equal((await pool.query("SELECT count(*)::int n FROM leads WHERE phone10 = '6000000032'")).rows[0].n, 1);
  await assert.rejects(inboundLead("12345", false), /10 digit/);
});
