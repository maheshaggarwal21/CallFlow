/**
 * A payment on the school site turns its lead to the "paid" code (N, Joined) by itself (client, 6 Dec 2026).
 * Every 10 minutes: the last 3 days' payments of every active person. Each payment is looked at once (payment_leads),
 * so a rep who changes the code afterwards isn't overruled.
 */
import pool from "../db/pool";
import { phone10 } from "../lib/crm/phone";
import { getCodes } from "./crm.service";
import { paymentsConfigured, paymentsFor, type Payment } from "./payments.service";
import { followUps, setCode } from "./aiCalls.service";

const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

export async function markPaidLeads(now = new Date()): Promise<number> {
  if (!paymentsConfigured()) return 0;
  const codes = await getCodes();
  const paid = Object.keys(codes).find((k) => codes[k].role === "paid");
  if (!paid) return 0;
  const { rows: people } = await pool.query<{ id: string }>("SELECT id FROM employees WHERE status = 'active'");
  const found: { p: Payment; filedUnder: string }[] = [];
  for (const e of people) {
    try {
      for (const p of await paymentsFor(e.id, istDay(new Date(now.getTime() - 2 * 86_400_000)), istDay(now))) found.push({ p, filedUnder: e.id });
    } catch { /* not linked on the school site: nothing to read */ }
  }
  let n = 0;
  for (const { p, filedUnder } of found) {
    const p10 = phone10(p.phone);
    if (!p10) continue;
    const { rows: [lead] } = await pool.query("SELECT id, current_code, assigned_to FROM leads WHERE phone10 = $1", [p10]);
    const { rowCount } = await pool.query("INSERT INTO payment_leads (payment_id, lead_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [p.id, lead?.id ?? null]);
    if (!rowCount || !lead || lead.current_code === paid) continue;
    // saved as the lead's rep (OmniDim for its leads), else as whoever the school site filed the payment under
    await setCode(lead.id, paid, null,
      `Payment received: ₹${p.amountPaise / 100} (${p.paymentMode || "payment"}, ${p.paidDate}). Marked ${codes[paid].label} automatically.`,
      lead.assigned_to ?? filedUnder);
    n++;
  }
  return n;
}

export function startPaidLeads() {
  // the follow-up calls run right after, so a lead that just paid is never chased
  const run = () => void markPaidLeads().then((n) => n && console.log(`[paid-leads] ${n} lead(s) marked paid`))
    .catch((e) => console.error(`[paid-leads] failed: ${(e as Error).message}`))
    .then(() => followUps()).then((n) => n && console.log(`[ai] ${n} follow-up call(s) queued`))
    .catch((e) => console.error(`[ai] follow-ups failed: ${(e as Error).message}`));
  setTimeout(run, 30_000).unref();
  setInterval(run, 10 * 60_000).unref();
}
