// After-5pm AI calling (client, 1 Dec 2026): what OmniDim calls, and the read-only settings for the Codes tab.
// Mounted at /api/v1/ai with the CRM (index.ts).
import { createHash, timingSafeEqual } from "crypto";
import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { requirePermission } from "../middleware/requirePermission";
import { pickTarget } from "../lib/ai/rules";
import { aiConfig, handleWebhook, sendBooking, summary } from "../services/aiCalls.service";
import { omnidimMock } from "../services/omnidim.service";
import { watiConfigured, watiDryRun } from "../services/wati.service";
import pool from "../db/pool";

const router = Router();

/** Constant-time, whatever the lengths; an unset or short secret never matches. */
function secretOk(given: unknown, secret: string | undefined) {
  if (!secret || secret.length < 32) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(String(given ?? "")), h(secret));
}

/**
 * The agent's WhatsApp tool (OmniDim Custom API "send_trial_booking_whatsapp"), called DURING the call. The agent reads
 * the answer aloud, so it is tiny and comes within ~5 s: { status: "sent" } or { status: "failed", reason }.
 */
router.post("/tools/send-trial-whatsapp", async (req, res) => {
  if (!secretOk(req.get("x-tool-secret"), process.env.OMNIDIM_TOOL_SECRET)) return res.status(401).json({ status: "failed", reason: "unauthorized" });
  if (!aiConfig().enabled) return res.json({ status: "failed", reason: "disabled" });
  try {
    const b = req.body ?? {};
    const target = pickTarget(b, aiConfig().did);
    if (!target) return res.json({ status: "failed", reason: "invalid_number" });
    // the lead is the number we called, even when they gave another WhatsApp number
    const ours = pickTarget({ from_number: b.from_number, to_number: b.to_number }, aiConfig().did);
    const lead = ours ? (await pool.query("SELECT id, name FROM leads WHERE phone10 = $1", [ours])).rows[0] : null;
    return res.json(await sendBooking(target, String(b.customer_name || lead?.name || ""), lead?.id ?? null, "ai_tool"));
  } catch (e) {
    console.error(`[ai] tool failed: ${(e as Error).message}`);
    return res.json({ status: "failed", reason: "server_error" });
  }
});

/**
 * OmniDim's post-call webhook (?token=…). Answers 200 at once (OmniDim gives up after 30 s and retries), then works:
 * the same call arriving twice is stored once (omnidim_events).
 */
router.post("/webhooks/omnidim", (req, res) => {
  if (!secretOk(req.query.token, process.env.OMNIDIM_WEBHOOK_SECRET)) return res.status(401).json({ error: "Unauthorized" });
  res.json({ ok: true });
  handleWebhook(req.body)
    .then((r) => console.log(`[ai] webhook call ${req.body?.call_id}: ${r}`))
    .catch((e) => console.error(`[ai] webhook call ${req.body?.call_id} failed: ${(e as Error).message}`));
});

/** Codes tab: the AI settings as they are now (read only; secrets only as set / not set). */
router.get("/settings", requireAuth, requirePermission("crm_settings"), (_req, res) => {
  const c = aiConfig();
  return res.json({
    enabled: c.enabled, window: `${c.start}–${c.end}`, morning: c.morning, test_numbers: c.allow.length,
    template: c.template, agent: c.agent, calling_number: c.did, campaign: process.env.OMNIDIM_CAMPAIGN_ID || null,
    omnidim: omnidimMock() ? "test mode (no key)" : "connected",
    wati: !watiConfigured() ? "not set up" : watiDryRun() ? "test mode (nothing sent)" : "connected",
    secrets: { tool: (process.env.OMNIDIM_TOOL_SECRET ?? "").length >= 32, webhook: (process.env.OMNIDIM_WEBHOOK_SECRET ?? "").length >= 32 },
  });
});

/** Codes tab / AI panel: one day's numbers (same as the 22:00 mail). */
router.get("/summary", requireAuth, requirePermission("crm_settings"), async (req, res) => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day ?? "")) ? String(req.query.day) : null;
  return res.json(await summary(day ? new Date(`${day}T12:00:00+05:30`) : new Date()));
});

export default router;
