/**
 * Leads the sheet sent with a "Not used" code (Z = "New") were stored as closed (dnc) until 1 Dec 2026. This moves the
 * ones no rep has worked back to New, with a history line. Dry run by default; --apply to change them.
 *   node dist/fixZLeads.js            # counts and a sample
 *   node dist/fixZLeads.js --apply
 */
import "dotenv/config";
import pool from "./db/pool";
import { getCodes } from "./services/crm.service";

async function main() {
  const apply = process.argv.includes("--apply");
  const codes = await getCodes();
  const unused = Object.entries(codes).filter(([, c]) => c.role === "unused").map(([k]) => k);
  if (!unused.length) { console.log("No code is set to Not used: nothing to do."); return; }
  // stuck = closed with a Not-used code, and no rep ever saved a status on it
  const stuck = `SELECT l.id FROM leads l WHERE l.status = 'dnc' AND l.current_code = ANY($1)
    AND NOT EXISTS (SELECT 1 FROM lead_interactions i WHERE i.lead_id = l.id AND i.kind = 'call_outcome' AND i.employee_id IS NOT NULL)`;
  const { rows: [n] } = await pool.query(`SELECT count(*)::int AS n FROM (${stuck}) x`, [unused]);
  const { rows: sample } = await pool.query(
    `SELECT l.lead_code, l.current_code, to_char(l.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') AS received FROM leads l WHERE l.id IN (${stuck})
     ORDER BY l.created_at DESC LIMIT 5`, [unused]);
  console.log(`Codes set to Not used: ${unused.join(", ")}. Leads stored as closed with them, never worked by a rep: ${n.n}`);
  console.table(sample);
  if (!apply) { console.log("Dry run: nothing changed. Add --apply to move them to New."); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `UPDATE leads SET status = 'new', current_code = NULL, next_followup_at = NULL, version = version + 1, updated_by = NULL, updated_at = NOW()
       WHERE id IN (${stuck}) RETURNING id`, [unused]);
    await client.query(
      `INSERT INTO lead_interactions (lead_id, kind, note, meta)
       SELECT x, 'system', 'Moved back to New: the sheet''s "New" status (Z) had been stored as closed', '{"source":"fix-z-20261201"}'::jsonb
       FROM unnest($1::uuid[]) x`, [rows.map((r) => r.id)]);
    await client.query("COMMIT");
    console.log(`Moved ${rows.length} leads to New.`);
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool.end());
