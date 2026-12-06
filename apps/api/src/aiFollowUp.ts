/**
 * One AI follow-up call by hand, for any lead (client, 6 Dec 2026). The automatic ones run every 10 minutes
 * (followUps in aiCalls.service); this is for a lead outside those rules.
 *   node dist/aiFollowUp.js LMS-115110 "aaj dopahar 12-1 baje ke around" "raat 9-10 baje"
 */
import "dotenv/config";
import pool from "./db/pool";
import { queueFollowUp } from "./services/aiCalls.service";

async function main() {
  const [code, lastCall, slot] = process.argv.slice(2);
  if (!code || !lastCall || !slot) throw new Error('usage: node dist/aiFollowUp.js <lead code> "<when we spoke>" "<their slot>"');
  const { rows: [l] } = await pool.query("SELECT id, lead_code, name, phone10, has_guitar FROM leads WHERE lead_code = $1", [code]);
  if (!l?.phone10) throw new Error(`${code}: no such lead or no phone`);
  console.log(`${code} queued for a follow-up call (line ${await queueFollowUp(l, lastCall, slot)})`);
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
