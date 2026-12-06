/**
 * One AI follow-up call to a lead whose ₹299 link was sent but not paid (client, 6 Dec 2026). The agent uses its
 * "FOLLOW-UP CALL" prompt section when call_type is "followup"; the webhook files the result like any AI call.
 *   node dist/aiFollowUp.js LMS-115110 "12-1 baje" "raat 10 baje"
 */
import "dotenv/config";
import pool from "./db/pool";
import { addContact } from "./services/omnidim.service";
import { cleanName } from "./lib/ai/rules";
import { omniUser } from "./services/aiCalls.service";

async function main() {
  const [code, lastCall, slot] = process.argv.slice(2);
  if (!code || !lastCall || !slot) throw new Error('usage: node dist/aiFollowUp.js <lead code> "<when we spoke>" "<their slot>"');
  const { rows: [l] } = await pool.query("SELECT id, lead_code, name, phone10, has_guitar FROM leads WHERE lead_code = $1", [code]);
  if (!l?.phone10) throw new Error(`${code}: no such lead or no phone`);
  const { line_id } = await addContact({
    to_number: `+91${l.phone10}`,
    custom_variables: { customer_name: cleanName(l.name), has_guitar: l.has_guitar ? "yes" : "no", call_type: "followup", last_call: lastCall, slot },
    metadata: { lead_id: l.id, lead_code: l.lead_code },
  });
  await pool.query("INSERT INTO lead_interactions (lead_id, employee_id, kind, note, meta) VALUES ($1, $2, 'system', $3, $4)",
    [l.id, (await omniUser()).id, "Queued for an OmniDim follow-up call (payment pending)", JSON.stringify({ source: "omnidim", line_id })]);
  console.log(`${code} queued for a follow-up call (line ${line_id})`);
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
