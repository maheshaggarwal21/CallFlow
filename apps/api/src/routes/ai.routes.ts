// After-5pm AI calling (client, 1 Dec 2026): what OmniDim calls, and the read-only settings for the Codes tab.
// Mounted at /api/v1/ai with the CRM (index.ts).
import { createHash, timingSafeEqual } from "crypto";
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { requireOwner } from "../middleware/requireOwner";
import { requirePermission } from "../middleware/requirePermission";
import { isMobile, pickTarget } from "../lib/ai/rules";
import { phone10 } from "../lib/crm/phone";
import { aiConfig, handBack, handleWebhook, HANDOFF_MSG, liveHandoff, loadAiSettings, sendBooking, summary, type AiSaved } from "../services/aiCalls.service";
import { omnidimMock, setAgentLive, setCampaignHours } from "../services/omnidim.service";
import { listTemplates, watiConfigured, watiDryRun } from "../services/wati.service";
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
  await loadAiSettings().catch(() => {});
  if (!aiConfig().enabled) return res.json({ status: "failed", reason: "disabled" });
  try {
    const b = req.body ?? {};
    const target = pickTarget(b, aiConfig().did);
    if (!target) return res.json({ status: "failed", reason: "invalid_number" });
    // the lead is the number we called, even when they gave another WhatsApp number
    const ours = pickTarget({ from_number: b.from_number, to_number: b.to_number }, aiConfig().did);
    const lead = ours ? (await pool.query("SELECT id, name FROM leads WHERE phone10 = $1", [ours])).rows[0] : null;
    // on a call-back the agent has no name and sends its placeholder "customer_name" (6 Dec 2026): use the lead's name
    const given = String(b.customer_name ?? "");
    const name = !given || /customer_name|\{\{/i.test(given) ? lead?.name ?? "" : given;
    return res.json(await sendBooking(target, name, lead?.id ?? null, "ai_tool"));
  } catch (e) {
    console.error(`[ai] tool failed: ${(e as Error).message}`);
    return res.json({ status: "failed", reason: "server_error" });
  }
});

/**
 * The agent's live-handoff tool (OmniDim Custom API "connect_to_counsellor", custom API transfer on): a warm lead goes
 * to a rep on a line now. `__omni_transfer_number` makes OmniDim transfer at once; "transfer_to_team" → the agent uses its transfer tool
 * (OmniDim's numbers); "no_one_free" (outside the team's hours) → the agent closes.
 */
router.post("/tools/connect-rep", async (req, res) => {
  if (!secretOk(req.get("x-tool-secret"), process.env.OMNIDIM_TOOL_SECRET)) return res.status(401).json({ status: "failed", reason: "unauthorized" });
  await loadAiSettings().catch(() => {});
  if (!aiConfig().enabled) return res.json({ status: "no_one_free" });
  try {
    const b = req.body ?? {};
    // fired on the first "हाँ" to the welcome, then with an invented goal (8-9 Dec 2026): only these words count; else ask first and retry
    if (!/^(hobby|professional|price|timing|join)$/i.test(String(b.customer_goal ?? "").trim())) {
      console.log(`[ai] handoff refused (goal "${String(b.customer_goal ?? "").slice(0, 40)}"): ask the qualifying questions first`);
      return res.json({ status: "ask_first" });
    }
    const r = await liveHandoff(pickTarget({ from_number: b.from_number, to_number: b.to_number }, aiConfig().did));
    if (!r) return res.json({ status: "no_one_free" });
    if (r === "team") { console.log("[ai] live handoff to the team numbers"); return res.json({ status: "transfer_to_team" }); }
    console.log(`[ai] live handoff to ${r.rep}`);
    return res.json({ status: "transferring", __omni_transfer_number: r.number, __omni_transfer_message: HANDOFF_MSG });
  } catch (e) {
    console.error(`[ai] handoff failed: ${(e as Error).message}`);
    return res.json({ status: "no_one_free" });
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

/** Codes tab: the AI settings as they are now (secrets only as set / not set). */
router.get("/settings", requireAuth, requirePermission("crm_settings"), async (_req, res) => {
  await loadAiSettings(true);
  const c = aiConfig();
  return res.json({
    enabled: c.enabled, start: c.start, end: c.end, morning: c.morning, test_only: c.testOnly, test_numbers: c.allow,
    template: c.template, whatsapp: c.whatsapp, catch_up: c.catchUp, catch_up_from: c.catchUpFrom, agent: c.agent, calling_number: c.did, campaign: process.env.OMNIDIM_CAMPAIGN_ID || null,
    omnidim: omnidimMock() ? "test mode (no key)" : "connected",
    wati: !watiConfigured() ? "not set up" : watiDryRun() ? "test mode (nothing sent)" : "connected",
    secrets: { tool: (process.env.OMNIDIM_TOOL_SECRET ?? "").length >= 32, webhook: (process.env.OMNIDIM_WEBHOOK_SECRET ?? "").length >= 32 },
  });
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time");
const settingsSchema = z.object({
  enabled: z.boolean(), start: hhmm, end: hhmm, morning: hhmm, test_only: z.boolean(),
  test_numbers: z.array(z.string().max(20)).max(20), template: z.string().trim().min(1).max(120), whatsapp: z.boolean(), catch_up: z.boolean(), catch_up_from: hhmm,
});

/** Codes tab: the Super Admin changes the AI settings (client, 6 Dec 2026). OmniDim's campaign hours follow the window. */
router.put("/settings", requireAuth, requireOwner, async (req, res) => {
  const b = settingsSchema.safeParse(req.body);
  const no = (message: string) => res.status(400).json({ error: message, message });
  if (!b.success) return no(b.error.issues[0].message);
  const v = b.data;
  if (v.start >= v.end) return no("Calling must end after it starts");
  if (v.end > "23:00") return no("Calling must end by 23:00");
  const numbers = [...new Set(v.test_numbers.map((x) => phone10(x)).filter((x): x is string => !!x))];
  if (numbers.length !== v.test_numbers.filter((x) => x.trim()).length || !numbers.every(isMobile)) return no("Each test number must be a 10-digit Indian mobile");
  if (v.test_only && !numbers.length) return no("Add at least one test number, or switch \"Test numbers only\" off");
  // the template's variables come from WATI (the first one gets the customer's name)
  let params = aiConfig().template === v.template ? aiConfig().params : null;
  if (watiConfigured()) {
    const t = (await listTemplates().catch(() => [])).find((x) => x.name === v.template);
    if (!t && !params) return no("That WhatsApp template isn't an approved template in WATI");
    if (t) params = t.params.map((p) => p.name);
  }
  const value: AiSaved = { ...v, test_numbers: numbers, params: params ?? ["1"] };
  const wasOn = aiConfig().enabled;
  await pool.query(
    `INSERT INTO crm_settings (key, value, updated_by, updated_at) VALUES ('ai', $1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = crm_settings.value || EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [JSON.stringify(value), req.user!.sub]);
  await loadAiSettings(true);
  // switched off: OmniDim's queue stops too, and what it still holds goes back to the reps now
  if (wasOn && !v.enabled) await handBack("before AI calling was switched off", new Date())
    .then((n) => console.log(`[ai] switched off: ${n} lead(s) handed back`))
    .catch((e) => console.error(`[ai] switch-off hand back failed: ${(e as Error).message}`));
  // every save, so a failed one is fixed by saving again
  try { await setAgentLive(v.enabled); } catch (e) {
    console.error(`[ai] agent number/transfer not switched ${v.enabled ? "on" : "off"}: ${(e as Error).message}`);
    const message = `Saved, but OmniDim's number and transfer could not be switched ${v.enabled ? "on" : "off"}. Try saving again.`;
    return res.status(502).json({ error: message, message });
  }
  try { await setCampaignHours(v.start, v.end); } catch (e) {
    console.error(`[ai] campaign hours not set: ${(e as Error).message}`);
    const message = "Saved, but OmniDim's calling hours could not be changed. Try saving again.";
    return res.status(502).json({ error: message, message });
  }
  return res.json({ ok: true });
});

/** Codes tab / AI panel: one day's numbers (same as the 22:00 mail). */
router.get("/summary", requireAuth, requirePermission("crm_settings"), async (req, res) => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day ?? "")) ? String(req.query.day) : null;
  return res.json(await summary(day ? new Date(`${day}T12:00:00+05:30`) : new Date()));
});

export default router;
