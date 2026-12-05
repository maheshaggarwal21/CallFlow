import { Router } from "express";
import { z } from "zod";
import { aiFeeType, aiPaidPhones } from "../services/aiCalls.service";
import { phone10 } from "../lib/crm/phone";
import pool from "../db/pool";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/requirePermission";
import { getSetting } from "../services/crm.service";
import { paymentsConfigured, paymentsFor, PaymentsError, type Payment } from "../services/payments.service";
import { byPaidThenEntered } from "../lib/paymentOrder";

// Payments tab (client, 14 Nov 2026): the school site's payments, read only. The school site answers one rep
// at a time, so this asks for each active person and merges. A User sees only their own; Admins and the
// Super Admin see everyone (the usual rank rule). Student email and phone leave this server only here.
const router = Router();
router.use(requireAuth, requirePermission("payments"));

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const bad = (res: any, status: number, message: string) => res.status(status).json({ error: message, message });

type PayCodes = Record<string, { label: string; color?: string }>;
/** The status codes 1, 2, 3… named on CRM & Pay Settings. Code 1 always exists: it is every payment's start. */
const payCodes = async (): Promise<PayCodes> => ({ "1": { label: "Code 1" }, ...(await getSetting<PayCodes>("pay_codes", {})) });

router.get("/", async (req, res) => {
  // no dates = every payment so far (client, 14 Nov 2026); either date narrows it
  const from = typeof req.query.from === "string" ? req.query.from : "";
  const to = typeof req.query.to === "string" ? req.query.to : "";
  if ((from && !DAY.test(from)) || (to && !DAY.test(to))) return bad(res, 400, "Dates must be YYYY-MM-DD");
  if (from && to && from > to) return bad(res, 400, "Pick a start date on or before the end date");

  const me = req.user!;
  const { rows: people } = await pool.query<{ id: string; name: string; role: string }>(
    me.role === "employee"
      ? "SELECT id, name, role FROM employees WHERE id = $1"
      : "SELECT id, name, role FROM employees WHERE status = 'active' ORDER BY name",
    me.role === "employee" ? [me.sub] : []);

  const connected = paymentsConfigured();
  const byId = new Map<string, Payment & { rep: string; superAdmin: boolean }>();
  const missing: { name: string; error: string }[] = [];
  if (connected) {
    // a few people at a time, so a large team doesn't flood the school's server
    for (let i = 0; i < people.length; i += 4) {
      await Promise.all(people.slice(i, i + 4).map(async (e) => {
        try {
          for (const p of await paymentsFor(e.id, from, to)) byId.set(p.id, { ...p, rep: p.representativeName || e.name, superAdmin: e.role === "owner" });
        } catch (err) {
          if (!(err instanceof PaymentsError)) throw err;
          missing.push({ name: e.name, error: err.message });
        }
      }));
    }
  }
  const ids = [...byId.keys()];
  const [codes, st, ai] = await Promise.all([
    payCodes(),
    ids.length ? pool.query<{ payment_id: string; code: string }>("SELECT payment_id, code FROM payment_status WHERE payment_id = ANY($1)", [ids]) : { rows: [] },
    // a payment from a number OmniDim sent the ₹299 link to (client, 1 Dec 2026)
    aiPaidPhones([...new Set([...byId.values()].map((p) => phone10(p.phone)).filter((x): x is string => !!x))]),
  ]);
  const statusOf = new Map(st.rows.map((r) => [r.payment_id, r.code]));
  const payments = [...byId.values()]
    .sort(byPaidThenEntered)
    .map((p) => {
      const omnidim = p.rep?.toLowerCase() === "omnidim" || ai.has(phone10(p.phone) ?? "");
      return {
        id: p.id, name: p.name, linked_to: p.linkedTo, email: p.email, phone: p.phone, amount: p.amountPaise / 100,
        // the school site files a payment with no rep under the Super Admin: OmniDim's customer is OmniDim's (client, 6 Dec 2026)
        paid_date: p.paidDate, mode: p.paymentMode, rep: omnidim && p.superAdmin ? "OmniDim" : p.rep, fee_type: omnidim && p.superAdmin ? aiFeeType(p) : p.feeType, receipt_url: p.receiptUrl, created_at: p.createdAt,
        status: statusOf.get(p.id) ?? "1",
        omnidim,
      };
    });
  return res.json({ from, to, connected, codes, payments, missing: missing.sort((a, b) => a.name.localeCompare(b.name)) });
});

/** Sets one payment's status code. Admins and the Super Admin only: a User sees their payments but doesn't grade them. */
router.patch("/:id/status", async (req, res) => {
  if (req.user!.role === "employee") return bad(res, 403, "Only an Admin or the Super Admin can change a payment's status");
  const id = z.string().min(1).max(100).safeParse(req.params.id);
  const code = z.object({ code: z.string().max(2) }).safeParse(req.body);
  if (!id.success || !code.success) return bad(res, 400, "Bad status");
  if (!(code.data.code in await payCodes())) return bad(res, 400, "That status code isn't set up on CRM & Pay Settings");
  // shortcut: the id isn't checked against the school site (one more call per click); a wrong id only stores an unused row
  await pool.query(
    `INSERT INTO payment_status (payment_id, code, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (payment_id) DO UPDATE SET code = EXCLUDED.code, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [id.data, code.data.code, req.user!.sub]);
  return res.json({ id: id.data, status: code.data.code });
});

export default router;
