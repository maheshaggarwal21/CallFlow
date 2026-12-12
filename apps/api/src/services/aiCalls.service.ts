/**
 * After-5pm AI calling (client, 1 Dec 2026; docs/ai-after5pm/README.md). Our server decides everything; OmniDim only
 * places calls, WATI only sends the WhatsApp.
 *   new lead 17:00–21:30 IST, no rep on it → queued on OmniDim's campaign, locked to the OmniDim user
 *   during the call the agent calls sendBooking (the WhatsApp tool) → WATI template with the ₹299 link
 *   after the call, OmniDim's webhook → handleWebhook: Interested = G, Call later = D at 9:30, No answer = A at 9:30,
 *     Not interested / Unclear = a note only. The AI never sets any other code.
 *   calling end + 30 min → eveningClose: leftovers handed to the reps, the owner's summary mail.
 */
import pool from "../db/pool";
import { phone10 } from "../lib/crm/phone";
import { DEFAULT_RETRY, nextState, type RetryRules } from "../lib/crm/rules";
import { classifyAiOutcome, cleanName, inWindow, isMobile, nextMorning, realValue, spokenSlot, spokenWhen, toolResult, wantsHuman, type AiOutcome } from "../lib/ai/rules";
import { getCodes, getSetting } from "./crm.service";
import { addContact, cancelRetries, getBalance, omnidimMock } from "./omnidim.service";
import { sendTemplate } from "./wati.service";
import { sendMail } from "./mail.service";
import { uploadAudioObject } from "./storage.service";
import { paymentsFor, PaymentsError, type Payment } from "./payments.service";

/**
 * What the Super Admin sets on the Codes tab (client, 6 Dec 2026), kept in crm_settings "ai". Until the first save,
 * and for anything not saved, the server's .env decides. Read again at most every 30 s (loadAiSettings).
 */
export type AiSaved = { enabled: boolean; start: string; end: string; morning: string; test_only: boolean; test_numbers: string[];
  template: string; params: string[]; whatsapp: boolean; catch_up: boolean; catch_up_from: string;
  // shortcut: no switch on the panel yet, set it in crm_settings ('ai' -> followup) until the client wants one
  followup?: boolean; rep_retry?: boolean };
let saved: Partial<AiSaved> = {};
let savedAt = 0;
export async function loadAiSettings(force = false) {
  if (!force && Date.now() - savedAt < 30_000) return;
  saved = (await pool.query("SELECT value FROM crm_settings WHERE key = 'ai'")).rows[0]?.value ?? {};
  savedAt = Date.now();
}
const envAllow = () => (process.env.AI_CALL_ALLOWLIST ?? "").split(",").map((s) => phone10(s)).filter((p): p is string => !!p);

export const aiConfig = () => ({
  enabled: saved.enabled ?? process.env.AI_AFTER5PM_ENABLED === "true",
  /** test numbers only: OmniDim calls (and WhatsApps) only `allow` */
  testOnly: saved.test_only ?? envAllow().length > 0,
  allow: saved.test_numbers ?? envAllow(),
  start: saved.start ?? (process.env.AI_WINDOW_START || "17:00"),
  end: saved.end ?? (process.env.AI_WINDOW_END || "21:30"),
  morning: saved.morning ?? (process.env.AI_MORNING_CALLBACK_TIME || "09:30"),
  /** WhatsApp on: the ₹299 link goes out through WATI; off: nothing is sent and the lead says to send it by hand */
  whatsapp: saved.whatsapp ?? true,
  /** when calling opens, the unassigned new leads since yesterday `catchUpFrom` (IST) get their call too */
  catchUp: saved.catch_up ?? process.env.AI_CATCH_UP_NIGHT === "true",
  catchUpFrom: saved.catch_up_from ?? "17:00",
  did: process.env.OMNIDIM_DID || "+919429491612",
  agent: process.env.OMNIDIM_AGENT_ID || "286468",
  template: saved.template ?? (process.env.WATI_TEMPLATE_BOOKING || "12_days_299_booking_details"),
  /** the template's variables in order; the first is the customer's name (12_days_299_booking_details has one: "1") */
  params: saved.params ?? (process.env.WATI_TEMPLATE_BOOKING_PARAMS || "1").split(",").map((x) => x.trim()).filter(Boolean),
  minBalance: Number(process.env.OMNIDIM_MIN_BALANCE_USD || 10),
  rate: Number(process.env.OMNIDIM_RATE_PER_MIN_USD || 0.063),
  /** the codes the AI may set (client, 1 Dec 2026): nothing else, ever */
  codes: { interested: "G", follow_up: "D", unreachable: "A" } as const,
});
const allowed = (p: string) => { const c = aiConfig(); return !c.testOnly || c.allow.includes(p); };

let omni: { id: string; name: string } | null = null;
/** The OmniDim user (migration 036): it saves the AI's results, holds the lock, shows as a face on Leads. */
export async function omniUser() {
  if (!omni) omni = (await pool.query("SELECT id, name FROM employees WHERE email = 'omnidim@callflow.system'")).rows[0] ?? null;
  if (!omni) throw new Error("The OmniDim user is missing (migration 036)");
  return omni;
}

// ── Alerts: one mail per kind per hour ─────────────────────────────────────
const lastAlert = new Map<string, number>();
const alertTo = () => (process.env.AI_ALERT_TO || process.env.UPLOAD_ALERT_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
export async function alert(kind: string, subject: string, text: string) {
  console.error(`[ai] ${kind}: ${subject}`);
  const to = alertTo();
  if (!to.length || Date.now() - (lastAlert.get(kind) ?? 0) < 60 * 60_000) return;
  lastAlert.set(kind, Date.now());
  await sendMail({ to, subject: `CallFlow AI: ${subject}`, text }).catch((e) => console.error(`[ai] alert mail failed: ${(e as Error).message}`));
}

const note = (leadId: string, kind: "system" | "ai_call" | "whatsapp", text: string, meta: object, by: string, callId: string | null = null) =>
  pool.query("INSERT INTO lead_interactions (lead_id, employee_id, kind, note, meta, call_id) VALUES ($1, $2, $3, $4, $5, $6)", [leadId, by, kind, text, JSON.stringify(meta), callId]);

// ── 1. A new lead arrives ──────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export type QueueResult = "queued" | "off" | "invalid_number" | "not_allowlisted" | "outside_window" | "rep_handling" | "duplicate" | "omnidim_error";

/**
 * Called (not awaited) by the lead intake for each NEW lead. The checks, in order; a lead that fails one stays with
 * the reps, with the reason saved. Switched off = the lead isn't touched at all.
 */
export async function maybeQueueAiCall(leadId: string, now = new Date(), backoff = [2_000, 10_000]): Promise<QueueResult> {
  await loadAiSettings();
  const c = aiConfig();
  if (!c.enabled) return "off";
  const { rows: [l] } = await pool.query(
    "SELECT id, lead_code, name, phone10, has_guitar, ai_status FROM leads WHERE id = $1", [leadId]);
  if (!l || l.ai_status) return "duplicate";
  const skip = async (reason: Exclude<QueueResult, "queued" | "off">) => {
    await pool.query("UPDATE leads SET ai_status = 'skipped', ai_skip_reason = $2 WHERE id = $1 AND ai_status IS NULL", [leadId, reason]);
    return reason;
  };
  if (!isMobile(l.phone10)) return skip("invalid_number");
  if (!allowed(l.phone10)) return skip("not_allowlisted");
  if (!inWindow(now, c.start, c.end)) return skip("outside_window");
  const { rows: [dup] } = await pool.query(
    "SELECT 1 FROM leads WHERE phone10 = $1 AND id <> $2 AND ai_queued_at > NOW() - INTERVAL '24 hours'", [l.phone10, leadId]);
  if (dup) return skip("duplicate");
  // Reps come first: a lead someone is assigned to, has open, or has saved a status on is never sent to OmniDim.
  // One statement, so a rep opening it at the same moment wins cleanly.
  const me = await omniUser();
  const { rowCount } = await pool.query(
    `UPDATE leads SET ai_status = 'queued', ai_queued_at = NOW(), locked_by = $2, locked_until = GREATEST($3::timestamptz, NOW() + INTERVAL '30 minutes')
     WHERE id = $1 AND ai_status IS NULL AND assigned_to IS NULL AND (locked_by IS NULL OR locked_until < NOW())
       AND NOT EXISTS (SELECT 1 FROM lead_interactions i WHERE i.lead_id = $1 AND i.kind = 'call_outcome')`,
    // held until the evening close hands leftovers back, however long OmniDim's queue is (client, 6 Dec 2026)
    [leadId, me.id, new Date(`${new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10)}T${shiftTime(c.end, 30)}:00+05:30`)]);
  if (!rowCount) return skip("rep_handling");

  const contact = {
    to_number: `+91${l.phone10}`,
    // call_type tells the agent which flow to use: "followup" calls are placed by scripts/aiFollowUp.ts (6 Dec 2026)
    custom_variables: { customer_name: cleanName(l.name), has_guitar: l.has_guitar == null ? "unknown" : l.has_guitar ? "yes" : "no", call_type: "new",
      human_available: humanAvailable(now), opening: OPENING.new },
    metadata: { lead_id: l.id, lead_code: l.lead_code },
  };
  let lastErr = "";
  for (let i = 0; i <= backoff.length; i++) {
    try {
      const { line_id } = await addContact(contact);
      await pool.query("UPDATE leads SET ai_line_id = $2 WHERE id = $1", [leadId, line_id]);
      await note(leadId, "system", `Queued for an OmniDim AI call${omnidimMock() ? " (test mode: no real call)" : ""}`, { source: "omnidim", line_id }, me.id);
      return "queued";
    } catch (e) {
      lastErr = (e as Error).message;
      if (i < backoff.length) await sleep(backoff[i]);
    }
  }
  // OmniDim unreachable: hand the lead straight back to the reps
  await pool.query(
    "UPDATE leads SET ai_status = 'skipped', ai_skip_reason = 'omnidim_error', locked_by = NULL, locked_until = NULL WHERE id = $1 AND locked_by = $2",
    [leadId, me.id]);
  await alert("omnidim_error", "a lead could not be sent to OmniDim", `Lead ${l.lead_code}: ${lastErr}\nIt stays with the reps.`);
  return "omnidim_error";
}

// ── 2. The WhatsApp: during the call (the agent's tool) or after it (fallback) ──

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);

export type SendResult = { status: "sent" } | { status: "failed"; reason: string };

/**
 * The ₹299 booking template (12_days_299_booking_details, its first variable = the name). Never twice to a number in
 * 24 h: a second ask answers "sent" without sending. `ms`: the agent waits for this mid-call, so 4 s at most.
 */
export async function sendBooking(p10: string, name: string, leadId: string | null, trigger: "ai_tool" | "ai_webhook_fallback", ms = 4_000): Promise<SendResult> {
  const c = aiConfig();
  if (!isMobile(p10)) return { status: "failed", reason: "invalid_number" };
  if (!allowed(p10)) return { status: "failed", reason: "not_allowlisted" };
  if (!c.whatsapp) return { status: "failed", reason: "whatsapp_off" };
  const { rows: [done] } = await pool.query(
    `SELECT count(*)::int AS n FROM wa_sends
     WHERE phone10 = $1 AND template = $2 AND status IN ('sent','mock') AND created_at > NOW() - INTERVAL '24 hours'`,
    [p10, c.template]);
  // the agent sends it again whenever the customer asks (client, 6 Dec 2026: no waiting time). 5 a day only stops an agent
  // stuck in a loop from flooding a customer's WhatsApp; the after-call fallback only sends when nothing was sent
  if (done.n && (trigger === "ai_webhook_fallback" || done.n >= 5)) return { status: "sent" };

  const started = Date.now();
  let status: "sent" | "mock" | "failed" = "failed", reason = "";
  let late: Promise<"sent" | "dry-run"> | null = null;
  try {
    // one request, no template list first (that alone can take over 4 s): the template's variables are known
    const t = { name: c.template, header: "", body: "", footer: "", buttons: [], params: c.params.map((n) => ({ name: n, sample: "" })) };
    const values = Object.fromEntries(c.params.map((n, i) => [n, i === 0 ? cleanName(name) || "there" : ""]));
    late = sendTemplate(p10, t, values);
    status = (await withTimeout(late, Math.max(500, ms - (Date.now() - started)))) === "sent" ? "sent" : "mock";
  } catch (e) {
    reason = (e as Error).message === "timeout" ? "wati_timeout" : "wati_error";
    console.error(`[ai] WhatsApp to ${p10.slice(0, 2)}******${p10.slice(-2)} failed: ${(e as Error).message}`);
  }
  const me = await omniUser();
  const lead = leadId ?? (await pool.query("SELECT id FROM leads WHERE phone10 = $1", [p10])).rows[0]?.id ?? null;
  const { rows: [row] } = await pool.query(
    "INSERT INTO wa_sends (lead_id, phone10, template, trigger, status, wati_response) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    [lead, p10, c.template, trigger, status, JSON.stringify(reason ? { error: reason } : { ok: true })]);
  // WATI answered after we gave up: it was sent after all, so the fallback mustn't send it again
  if (status === "failed" && late) {
    late.then((m) => pool.query("UPDATE wa_sends SET status = $2, wati_response = '{\"late\":true}' WHERE id = $1", [row.id, m === "sent" ? "sent" : "mock"])).catch(() => {});
  }
  if (lead) {
    const how = trigger === "ai_tool" ? "during the OmniDim call" : "after the OmniDim call";
    await note(lead, "whatsapp", status === "failed"
      ? `WhatsApp "${c.template}" NOT sent ${how} (${reason})`
      : `WhatsApp "${c.template}" ${status === "mock" ? "previewed (test mode, not sent)" : "sent"} ${how} to ${p10}`,
    { whatsapp: { template: c.template, trigger, status, reason: reason || null } }, me.id);
  }
  return status === "failed" ? { status: "failed", reason } : { status: "sent" };
}

// ── 3. After the call: OmniDim's webhook ───────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS_OF: Record<AiOutcome, string | null> = {
  retrying: "queued", pending: "queued", unreachable: "unreachable", interested: "interested",
  follow_up: "follow_up", not_interested: "not_interested", unclear: "unclear",
};

/** A status code saved as OmniDim (or `byId`), like a rep's save from the table; the lock is released. */
export async function setCode(leadId: string, code: string, followUp: Date | null, text: string, byId?: string) {
  const [codes, rules, me] = await Promise.all([getCodes(), getSetting<RetryRules>("retry_rules", DEFAULT_RETRY), byId ? { id: byId } : omniUser()]);
  if (!codes[code] || codes[code].role === "unused") { await release(leadId, `${text} (code ${code} is not in use, so no status was set)`); return; }
  const { rows: [l] } = await pool.query("SELECT attempts FROM leads WHERE id = $1", [leadId]);
  const s = nextState(l.attempts, { version: 1, code, quick: true, callback_at: followUp?.toISOString() ?? null }, rules, new Date(), codes);
  await pool.query(
    `INSERT INTO lead_interactions (lead_id, employee_id, kind, code, note, next_followup_at, meta) VALUES ($1, $2, 'call_outcome', $3, $4, $5, $6)`,
    [leadId, me.id, code, text, s.next_followup_at, JSON.stringify({ status: s.status, attempts: s.attempts, source: "omnidim" })]);
  // the rep (if any) stays as it was: "call me later" is for any rep (client, 1 Dec 2026)
  await pool.query(
    `UPDATE leads SET status = $2::text, current_code = $3, next_followup_at = $4, attempts = $5, last_contacted_at = NOW(),
       callback_set_by = CASE WHEN $2::text = 'callback' THEN $6::uuid END, version = version + 1, updated_by = $6, updated_at = NOW(),
       locked_by = NULL, locked_until = NULL
     WHERE id = $1`,
    [leadId, s.status, s.current_code, s.next_followup_at, s.attempts, me.id]);
}
async function release(leadId: string, text: string) {
  const me = await omniUser();
  await note(leadId, "system", text, { source: "omnidim" }, me.id);
  await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL, version = version + 1, updated_at = NOW() WHERE id = $1 AND locked_by = $2", [leadId, me.id]);
}

/**
 * Every call of our agent becomes a row in calls under the OmniDim user (client, 5 Dec 2026), so it shows in Recordings
 * and in OmniDim's report like a rep's call. Once per call_id (source_file_key). The recording is copied into R2 after.
 */
export async function saveAiCall(p: any, leadId: string | null, waitForAudio = false): Promise<string | null> {
  const callId = Number(p.call_id);
  const at = new Date(`${String(p.start_time || p.call_date || "").replace(" ", "T")}Z`); // OmniDim sends UTC without a zone
  const secs = Math.max(0, Math.round(Number(p.call_duration) || 0));
  const me = await omniUser();
  // a lead calling the AI's number back is inbound: the customer is from_number, not our own number (6 Dec 2026)
  const inbound = p.call_direction === "inbound";
  const { rows: [row] } = await pool.query(
    `INSERT INTO calls (source, source_file_key, call_direction, caller_phone, called_at, duration_secs, employee_id, lead_id, is_misc, misc_reason)
     VALUES ('omnidim', $1, $9, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (source_file_key) DO NOTHING RETURNING id`,
    [`omnidim/${callId}`, phone10(String((inbound ? p.from_number : p.to_number) ?? "")) || null, Number.isNaN(+at) ? new Date() : at, secs, me.id, leadId,
      secs < 10, secs < 10 ? "Short duration — possible disconnect" : null, inbound ? "inbound" : "outbound"]);
  if (!row) return null;
  const url = typeof p.recording_url === "string" ? p.recording_url : typeof p.call_report?.recording_url === "string" ? p.call_report.recording_url : null;
  if (url && secs > 0 && RECORDING_URL.test(url)) {
    const audio = saveRecording(row.id, callId, url, Number.isNaN(+at) ? new Date() : at);
    if (waitForAudio) await audio; else void audio;
  }
  return row.id;
}

/** only OmniDim's own recording links are fetched (the URL comes in the webhook); a 10-min call is about 2.5 MB */
const RECORDING_URL = /^https:\/\/omnidim\.io\/api\/v1\/recording\/\d+(\?|$)/;
const MAX_RECORDING_BYTES = 25 * 1024 * 1024;

// shortcut: the retries wait in memory (now, +1 min, +5 min); an API restart in between leaves that call without audio,
// re-run saveRecording for it if that ever matters
async function saveRecording(callRowId: string, callId: number, url: string, at: Date) {
  for (const wait of [0, 60_000, 300_000]) {
    await sleep(wait);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(60_000), redirect: "error" });
      const type = r.headers.get("content-type") ?? "";
      if (!r.ok || !type.startsWith("audio/")) continue; // not ready yet
      if (Number(r.headers.get("content-length") ?? 0) > MAX_RECORDING_BYTES) break;
      const body = Buffer.from(await r.arrayBuffer());
      if (body.length > MAX_RECORDING_BYTES) break;
      const key = `omnidim/${at.toISOString().slice(0, 10)}/${callId}.${/wav/.test(type) ? "wav" : "mp3"}`;
      if (!(await uploadAudioObject(key, body, type))) continue;
      await pool.query("UPDATE calls SET audio_storage_key = $1, updated_at = NOW() WHERE id = $2", [key, callRowId]);
      return;
    } catch { /* try again */ }
  }
  console.error(`[ai] recording of OmniDim call ${callId} not saved`);
}

const LABEL: Record<string, string> = { "no-answer": "no answer", busy: "busy", failed: "failed", canceled: "cancelled", voicemail_detected: "voicemail", completed: "answered" };

/** Returns what was done, for logs and tests. Safe to call twice with the same call: the second is ignored. */
export async function handleWebhook(p: any, now = new Date()): Promise<string> {
  await loadAiSettings();
  const c = aiConfig();
  const callId = Number(p?.call_id);
  if (!Number.isSafeInteger(callId) || callId <= 0) return "no_call_id";
  let leadId: string | null = UUID.test(String(p.metadata?.lead_id ?? "")) ? p.metadata.lead_id : null;
  if (leadId && !(await pool.query("SELECT 1 FROM leads WHERE id = $1", [leadId])).rows[0]) leadId = null;
  if (!leadId) {
    const callee = phone10(String(p.to_number ?? "")) === phone10(c.did) ? p.from_number : p.to_number;
    leadId = (await pool.query("SELECT id FROM leads WHERE phone10 = $1", [phone10(String(callee ?? ""))])).rows[0]?.id ?? null;
  }
  const { rowCount } = await pool.query(
    "INSERT INTO omnidim_events (call_id, lead_id, event, payload) VALUES ($1, $2, $3, $4) ON CONFLICT (call_id) DO NOTHING",
    [callId, leadId, String(p.call_status ?? ""), JSON.stringify(p)]);
  if (!rowCount) return "duplicate";
  if (p.bot_id && String(p.bot_id) !== c.agent) return "other_agent";
  // switched off (12 Dec 2026): leads OmniDim already held still get dialled, and each no-answer books a new retry
  // (a minute later: OmniDim may book the retry after it sends this; its first retry is 20 min out)
  if (!c.enabled) setTimeout(() => cancelRetries().then((n) => n && console.log(`[ai] off: cancelled ${n} OmniDim retries`))
    .catch((e) => console.error(`[ai] off: cancel retries failed: ${(e as Error).message}`)), 60_000).unref();
  await saveAiCall(p, leadId).catch((e) => console.error(`[ai] call ${callId} not saved to calls: ${(e as Error).message}`));
  // the history card plays this saved copy (R2, seekable), not OmniDim's link
  const callRow: string | null = (await pool.query("SELECT id FROM calls WHERE source_file_key = $1", [`omnidim/${callId}`])).rows[0]?.id ?? null;
  // the calls trigger (crm_link_call) hands a new call to OmniDim's nearest saved status, often the previous try's: take it back
  if (callRow) await pool.query("UPDATE lead_interactions SET call_id = NULL WHERE call_id = $1 AND kind = 'call_outcome'", [callRow]);
  if (!leadId) return "no_lead";

  const outcome = classifyAiOutcome(p);
  const tool = toolResult(p);
  const rep = p.call_report ?? {};
  const rec = typeof p.recording_url === "string" ? p.recording_url : typeof rep.recording_url === "string" ? rep.recording_url : null;
  const attempt = Number(p.retry?.attempt ?? (p.retry_count != null ? Number(p.retry_count) + 1 : 1)) || 1;
  const me = await omniUser();
  const { rows: [l] } = await pool.query(
    `UPDATE leads SET ai_call_id = $2, ai_attempts = GREATEST(ai_attempts, $3), ai_last_event_at = NOW(),
       ai_summary = COALESCE($4, ai_summary), ai_recording_url = COALESCE($5, ai_recording_url), ai_extracted = COALESCE($6, ai_extracted)
     WHERE id = $1 RETURNING ai_status, phone10, name`,
    [leadId, callId, attempt, rep.summary ?? null, rec, rep.extracted_variables ? JSON.stringify(rep.extracted_variables) : null]);
  const secs = Number(p.call_duration) || 0;
  await note(leadId, "ai_call",
    `OmniDim call ${attempt > 1 ? `(try ${attempt}) ` : ""}· ${LABEL[p.call_status] ?? p.call_status} · ${Math.floor(secs / 60)}m ${secs % 60}s` +
    (rep.summary ? ` · ${String(rep.summary).slice(0, 1500)}` : ""),
    { omnidim: { call_id: callId, status: p.call_status, duration_secs: secs, recording_url: rec, whatsapp_tool: tool, outcome, attempt,
      lead_interest: rep.extracted_variables?.lead_interest ?? null, follow_up_time: rep.extracted_variables?.follow_up_time ?? null } }, me.id, callRow);

  // Asked for a person: due for any rep now (or 9:30 next morning), taken off OmniDim, even on a follow-up call
  if (wantsHuman(p)) {
    // a student who already joined (or a closed lead) keeps their status: the reps see the call in the history
    const { rows: [cur] } = await pool.query("SELECT current_code FROM leads WHERE id = $1", [leadId]);
    const role = cur?.current_code ? (await getCodes())[cur.current_code]?.role : undefined;
    if (role === "paid" || role === "closed") {
      await note(leadId, "system", `Customer asked for the team on an OmniDim call; status ${cur.current_code} kept.`, { source: "omnidim" }, me.id);
      return "wants_human (status kept)";
    }
    const open = inWindow(now, HUMAN_HOURS.start, HUMAN_HOURS.end);
    await setCode(leadId, c.codes.follow_up, open ? now : nextMorning(now, HUMAN_HOURS.start),
      `Customer asked for the team (a person, or a request only the team can decide${ev0(p)}). Call them${open ? " now" : " this morning"}.`);
    await pool.query("UPDATE leads SET ai_status = 'follow_up', assigned_to = CASE WHEN assigned_to = $2 THEN NULL ELSE assigned_to END WHERE id = $1", [leadId, me.id]);
    return "wants_human";
  }
  // Only a lead OmniDim still holds gets a result; one already handed to the reps keeps what they did
  if (l.ai_status !== "queued") return `recorded (lead already ${l.ai_status})`;
  if (outcome === "retrying" || outcome === "pending") return outcome;

  const morning = nextMorning(now, c.morning);
  const ev = rep.extracted_variables ?? {};
  if (outcome === "interested") {
    let sent = tool === "sent" || !!(await pool.query(
      "SELECT 1 FROM wa_sends WHERE phone10 = $1 AND template = $2 AND status IN ('sent','mock') AND created_at > NOW() - INTERVAL '24 hours'",
      [l.phone10, c.template])).rows[0];
    if (!sent) {
      // the agent told them "the team will send it in a few minutes": this keeps that promise
      const other = [ev.confirmed_whatsapp_number, ev.callback_phone_number].map((x) => phone10(String(x ?? ""))).find(isMobile);
      sent = (await sendBooking(other ?? l.phone10, l.name, leadId, "ai_webhook_fallback", 15_000)).status === "sent";
    }
    if (!sent && c.whatsapp) await alert("wa_fallback_failed", "payment link NOT delivered", `An interested lead did not get the ₹299 link on WhatsApp. Open it in Leads and send it by hand. Lead id ${leadId}`);
    await setCode(leadId, c.codes.interested, null, sent
      ? "OmniDim handled this call and sent the payment link on WhatsApp"
      : "OmniDim handled this call: interested, but the payment link was NOT delivered. Send it by hand.");
  } else if (outcome === "follow_up") {
    const when = String(ev.follow_up_time ?? "").trim();
    await setCode(leadId, c.codes.follow_up, morning, `OmniDim: asked to be called later${realValue(when) ? ` ("${when.slice(0, 120)}")` : ""}. For any rep.`);
  } else if (outcome === "unreachable") {
    await setCode(leadId, c.codes.unreachable, morning, `OmniDim: no answer after ${attempt} ${attempt === 1 ? "try" : "tries"}. Back with the reps.`);
  } else if (outcome === "unclear" && secs >= 60) {
    // a real conversation OmniDim couldn't label (client, 7 Dec 2026): a rep calls back, it never falls back to A
    const open = inWindow(now, HUMAN_HOURS.start, HUMAN_HOURS.end);
    await setCode(leadId, c.codes.follow_up, open ? now : nextMorning(now, HUMAN_HOURS.start),
      `OmniDim talked ${Math.floor(secs / 60)}m ${secs % 60}s but got no clear answer${ev0(p)}. Call them back${open ? " now" : " this morning"}.`);
  } else {
    await release(leadId, outcome === "not_interested"
      ? `OmniDim: not interested${ev.lead_interest ? ` ("${String(ev.lead_interest).slice(0, 200)}")` : ""}. Status left as it was.`
      : "OmniDim: the result was unclear. The lead is back with the reps.");
  }
  // a lead OmniDim talked to stays OmniDim's, so its leads and payments can be tracked (client, 6 Dec 2026)
  const talked = outcome === "interested" || outcome === "follow_up" || outcome === "not_interested";
  await pool.query("UPDATE leads SET ai_status = $2, assigned_to = CASE WHEN $3 THEN COALESCE(assigned_to, $4) ELSE assigned_to END WHERE id = $1",
    [leadId, STATUS_OF[outcome], talked, me.id]);
  return outcome;
}

// ── 4. Faces on Leads, Payments ────────────────────────────────────────────

/** OmniDim's face on Leads: the lead it is calling (the oldest it still holds; it calls one at a time). */
export async function aiPresence() {
  const { rows } = await pool.query(
    `SELECT l.id, l.lead_code, l.name, count(*) OVER ()::int AS holding FROM leads l
     WHERE l.ai_status = 'queued' ORDER BY l.ai_queued_at LIMIT 1`);
  return rows[0] ?? null;
}

/** The numbers OmniDim sent the booking link to, or whose lead is OmniDim's: a payment from one shows "Handled by OmniDim". */
export async function aiPaidPhones(phones: string[]): Promise<Set<string>> {
  if (!phones.length) return new Set();
  const me = await omniUser();
  const { rows } = await pool.query(
    `SELECT DISTINCT w.phone10 FROM wa_sends w WHERE w.phone10 = ANY($1) AND w.status IN ('sent','mock')
     UNION SELECT l.phone10 FROM leads l WHERE l.phone10 = ANY($1) AND (l.ai_status = 'interested' OR l.assigned_to = $2)`, [phones, me.id]);
  return new Set(rows.map((r) => r.phone10));
}

/** An OmniDim customer's ₹299 is the trial, even when the school site typed it "Other" (it does for rep-less payments). */
export const aiFeeType = (p: Pick<Payment, "amountPaise" | "feeType">) =>
  p.amountPaise === 29_900 && p.feeType.trim().toLowerCase() === "other" ? "Trial" : p.feeType;

/**
 * One person's payments as CallFlow counts them (client, 6 Dec 2026). The school site files a payment with no rep under
 * the Super Admin: one from OmniDim's customer counts for OmniDim instead, and its ₹299 is a trial even when the
 * school site typed it "Other". Everyone else gets the school site's list as it is.
 */
export async function repPayments(id: string, from: string, to: string, fresh = false): Promise<Payment[]> {
  const me = await omniUser();
  const { rows: owners } = await pool.query<{ id: string }>("SELECT id FROM employees WHERE role = 'owner' AND status = 'active' AND id <> $1", [me.id]);
  const isOwner = owners.some((o) => o.id === id);
  if (id !== me.id && !isOwner) return paymentsFor(id, from, to, fresh);
  const aiOf = async (list: Payment[]) => aiPaidPhones([...new Set(list.map((p) => phone10(p.phone)).filter((x): x is string => !!x))]);
  if (isOwner) {
    const list = await paymentsFor(id, from, to, fresh);
    const ai = await aiOf(list);
    return list.filter((p) => !ai.has(phone10(p.phone) ?? ""));
  }
  // someone the school site hasn't linked has no payments there
  const linked = (pid: string) => paymentsFor(pid, from, to, fresh).catch((e) => {
    if (e instanceof PaymentsError && /isn't linked/.test(e.message)) return [] as Payment[];
    throw e;
  });
  const byId = new Map((await linked(id)).map((p) => [p.id, p]));
  for (const o of owners) {
    const list = await linked(o.id);
    const ai = await aiOf(list);
    for (const p of list) if (ai.has(phone10(p.phone) ?? "")) {
      byId.set(p.id, { ...p, feeType: aiFeeType(p) });
    }
  }
  return [...byId.values()].sort((a, b) => (a.paidDate < b.paidDate ? 1 : a.paidDate > b.paidDate ? -1 : 0));
}

// ── 5. Daily jobs (IST): balance check 1 h before calling opens, close + summary 30 min after it ends ──

/** "HH:MM" moved by `min` minutes, kept inside the same day (00:00–23:58) */
export const shiftTime = (hhmm: string, min: number) => {
  const m = Math.min(23 * 60 + 58, Math.max(0, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) + min));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export async function balanceCheck() {
  const c = aiConfig();
  const b = await getBalance();
  if (!b) return null;
  const problems = [
    b.usd < c.minBalance ? `balance is $${b.usd.toFixed(2)} (about ${Math.round(b.minutes)} minutes), below $${c.minBalance}` : "",
    !b.auto_recharge && !b.usage_based ? "auto-recharge is OFF" : "",
  ].filter(Boolean);
  if (problems.length) await alert("balance", `OmniDim ${problems.join(" and ")}`, `Before tonight's AI calls: ${problems.join("; ")}.\nTop up in the OmniDim dashboard (Billing). With no balance, calls fail silently.`);
  return { ...b, problems };
}

/** OmniDim's waiting retries cancelled and every lead it still has queued handed back to the reps (due `due`). */
export async function handBack(why: string, due: Date): Promise<number> {
  const c = aiConfig();
  const me = await omniUser();
  const cancelled = await cancelRetries().catch((e) => { console.error(`[ai] cancel retries failed: ${(e as Error).message}`); return -1; });
  if (cancelled < 0) await alert("cancel_retries", "could not cancel OmniDim's waiting retries",
    "OmniDim may still call some leads again. Cancel them in the OmniDim dashboard (the campaign → Cancel retries).");
  const { rows: left } = await pool.query("SELECT id, ai_attempts FROM leads WHERE ai_status = 'queued' AND locked_by = $1", [me.id]);
  for (const l of left) {
    if (l.ai_attempts > 0) {
      await setCode(l.id, c.codes.unreachable, due, `OmniDim: no answer ${why} (${l.ai_attempts} ${l.ai_attempts === 1 ? "try" : "tries"}). Back with the reps.`);
      await pool.query("UPDATE leads SET ai_status = 'unreachable' WHERE id = $1", [l.id]);
    } else {
      await release(l.id, `OmniDim didn't reach this lead ${why}. It's back with the reps.`);
      await pool.query("UPDATE leads SET ai_status = 'unclear', ai_skip_reason = 'not_reached' WHERE id = $1", [l.id]);
    }
  }
  return left.length;
}

/** After calling ends (+30 min): leftovers to the reps, then the owner's summary. */
export async function eveningClose(now = new Date()) {
  const c = aiConfig();
  const handed_back = await handBack(`before calling ended (${c.end})`, nextMorning(now, c.morning));
  return { handed_back, summary: await summary(now) };
}

/** The evening in numbers (the 22:00 mail; also the AI panel). */
export async function summary(now = new Date(), from?: Date, to?: Date) {
  const day = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const a = from ?? new Date(`${day}T00:00:00+05:30`), b = to ?? new Date(`${day}T23:59:59+05:30`);
  const [{ rows: [k] }, { rows: skipped }, { rows: wa }, { rows: mins }, { rows: interested }] = await Promise.all([
    pool.query(
      `SELECT count(*) FILTER (WHERE ai_status IS NOT NULL)::int AS seen,
              count(*) FILTER (WHERE ai_queued_at IS NOT NULL)::int AS pushed,
              count(*) FILTER (WHERE ai_call_id IS NOT NULL)::int AS called,
              count(*) FILTER (WHERE ai_status = 'interested')::int AS interested,
              count(*) FILTER (WHERE ai_status = 'follow_up')::int AS follow_up,
              count(*) FILTER (WHERE ai_status = 'not_interested')::int AS not_interested,
              count(*) FILTER (WHERE ai_status = 'unreachable')::int AS unreachable,
              count(*) FILTER (WHERE ai_status = 'unclear')::int AS unclear
       FROM leads WHERE created_at BETWEEN $1 AND $2`, [a, b]),
    pool.query("SELECT ai_skip_reason AS reason, count(*)::int AS n FROM leads WHERE created_at BETWEEN $1 AND $2 AND ai_status = 'skipped' GROUP BY 1 ORDER BY 2 DESC", [a, b]),
    pool.query("SELECT trigger, status, count(*)::int AS n FROM wa_sends WHERE created_at BETWEEN $1 AND $2 GROUP BY 1, 2 ORDER BY 1, 2", [a, b]),
    pool.query("SELECT COALESCE(sum((payload->>'call_duration')::int), 0)::int AS secs, count(*)::int AS calls FROM omnidim_events WHERE received_at BETWEEN $1 AND $2", [a, b]),
    pool.query("SELECT id, lead_code, name FROM leads WHERE created_at BETWEEN $1 AND $2 AND ai_status = 'interested' ORDER BY created_at", [a, b]),
  ]);
  const minutes = Math.round(mins[0].secs / 6) / 10;
  return { day, ...k, skipped, whatsapp: wa, calls: mins[0].calls, minutes, cost_usd: Math.round(minutes * aiConfig().rate * 100) / 100, interested_leads: interested };
}

type Wa = { trigger: string; status: string; n: number };
export function summaryText(s: Awaited<ReturnType<typeof summary>>, site = process.env.WEB_ORIGIN?.split(",")[0] ?? "") {
  const wa = (t: string, st: string) => s.whatsapp.filter((w: Wa) => w.trigger === t && w.status === st).reduce((n: number, w: Wa) => n + w.n, 0);
  return [
    `After-5pm AI calls, ${s.day}`, "",
    `New leads seen: ${s.seen} · sent to OmniDim: ${s.pushed} · called: ${s.called} (${s.calls} calls, ${s.minutes} min, about $${s.cost_usd})`,
    `Interested: ${s.interested} · Call later: ${s.follow_up} · Not interested: ${s.not_interested} · No answer: ${s.unreachable} · Unclear / not reached: ${s.unclear}`,
    `WhatsApp: during the call ${wa("ai_tool", "sent") + wa("ai_tool", "mock")}, after the call ${wa("ai_webhook_fallback", "sent") + wa("ai_webhook_fallback", "mock")}, failed ${wa("ai_tool", "failed") + wa("ai_webhook_fallback", "failed")}`,
    `Not sent to OmniDim: ${s.skipped.map((x: { reason: string; n: number }) => `${x.reason} ${x.n}`).join(", ") || "none"}`, "",
    s.interested_leads.length ? "Interested leads (payment link sent, check the payment):" : "",
    ...s.interested_leads.map((l: { id: string; lead_code: string; name: string | null }) => `- ${l.lead_code} ${l.name ?? ""} ${site}/dashboard/crm?lead=${l.id}`),
  ].filter((x, i, all) => x !== "" || all[i - 1] !== "").join("\n");
}

/**
 * When calling opens (client's day test, 6 Dec 2026): the unassigned new leads since yesterday `catchUpFrom` IST that the
 * AI never called (it was closed, off, or on test numbers) get their call now, oldest first. The usual checks run
 * again, so a lead a rep took meanwhile is left alone.
 */
export async function catchUpNight(now = new Date()) {
  const day = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT id FROM leads
     WHERE (ai_status IS NULL OR (ai_status = 'skipped' AND ai_skip_reason IN ('outside_window', 'not_allowlisted')))
       AND assigned_to IS NULL AND created_at >= (($1::date - 1) + $2::time) AT TIME ZONE 'Asia/Kolkata'
     ORDER BY created_at`, [day, aiConfig().catchUpFrom]);
  const results: Record<string, number> = {};
  for (const r of rows) {
    await pool.query("UPDATE leads SET ai_status = NULL, ai_skip_reason = NULL WHERE id = $1 AND ai_status = 'skipped'", [r.id]);
    const q = await maybeQueueAiCall(r.id, now).catch((e) => { console.error(`[ai] catch-up ${r.id}: ${(e as Error).message}`); return "error"; });
    results[q] = (results[q] ?? 0) + 1;
  }
  console.log(`[ai] catch-up at ${aiConfig().start}: ${JSON.stringify(results)}`);
  return results;
}

/**
 * When calling opens (client, 7 Dec 2026): the leads a rep marked "not picked" (code A) earlier today get one AI call.
 * The rep stays the lead's owner; a lead a rep has open right now, or saved again since, is left alone.
 * The webhook and the evening close treat them like any lead OmniDim holds.
 */
export async function retryRepNoAnswers(now = new Date()) {
  const c = aiConfig();
  const me = await omniUser();
  const day = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const until = new Date(`${day}T${shiftTime(c.end, 30)}:00+05:30`);
  const { rows } = await pool.query(
    `UPDATE leads l SET ai_status = 'queued', ai_skip_reason = NULL, ai_attempts = 0, ai_queued_at = NOW(), locked_by = $2, locked_until = $4
     WHERE l.current_code = $3 AND l.status = 'retry' AND (l.locked_by IS NULL OR l.locked_until < NOW())
       AND (l.ai_status IS DISTINCT FROM 'queued')
       AND (SELECT i.employee_id FROM lead_interactions i WHERE i.lead_id = l.id AND i.kind = 'call_outcome' ORDER BY i.created_at DESC LIMIT 1) <> $2
       AND (SELECT max(i.created_at) FROM lead_interactions i WHERE i.lead_id = l.id AND i.kind = 'call_outcome')
           >= ($1::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
     RETURNING l.id, l.lead_code, l.name, l.phone10, l.has_guitar`,
    [day, me.id, c.codes.unreachable, until]);
  let queued = 0;
  for (const l of rows) {
    if (!isMobile(l.phone10) || !allowed(l.phone10)) { await release(l.id, "Not called by OmniDim (number not callable). Back with the reps."); await pool.query("UPDATE leads SET ai_status = 'skipped', ai_skip_reason = 'invalid_number' WHERE id = $1", [l.id]); continue; }
    try {
      const { line_id } = await addContact({
        to_number: `+91${l.phone10}`,
        custom_variables: { customer_name: cleanName(l.name), has_guitar: l.has_guitar == null ? "unknown" : l.has_guitar ? "yes" : "no", call_type: "new",
          human_available: humanAvailable(now), opening: OPENING.new },
        metadata: { lead_id: l.id, lead_code: l.lead_code },
      });
      await pool.query("UPDATE leads SET ai_line_id = $2 WHERE id = $1", [l.id, line_id]);
      await note(l.id, "system", "Not picked by the rep today: queued for an OmniDim AI call this evening", { source: "omnidim", line_id }, me.id);
      queued++;
    } catch (e) {
      await release(l.id, `OmniDim call not queued (${(e as Error).message.slice(0, 120)}). Back with the reps.`);
      await pool.query("UPDATE leads SET ai_status = 'unclear', ai_skip_reason = 'queue_failed' WHERE id = $1", [l.id]);
    }
  }
  console.log(`[ai] rep no-answers at ${c.start}: ${queued} of ${rows.length} queued`);
  return queued;
}

/**
 * Once a minute inside the API (production): each job once a day at its IST time, or as soon after as the API is up.
 * The day each job last ran is kept in the database, so a restart doesn't run it twice.
 */
// ── Follow-up: the ₹299 link was sent, no payment yet (client, 6 Dec 2026) ──
// The agent's "FOLLOW-UP CALL" prompt section takes over when call_type is "followup".
export const FOLLOW_UP_NOTE = "Queued for an OmniDim follow-up call (payment pending)";
// The welcome message is fixed text with {{opening}} in it, so a follow-up says why we call in its very first line (6 Dec 2026)
export const OPENING = {
  new: "आपने guitar classes के लिए हमारा form भरा था, उसी के बारे में call किया है।",
  followup: (lastCall: string) => `आपसे ${lastCall} हमारी बात हुई थी, उसी के बारे में call किया है।`,
};

// ── A customer who wants a person (client, 6 Dec 2026) ──
// The agent transfers live to the team's number while someone answers it; otherwise it promises a call back.
// shortcut: hours fixed here (the team answers 9:30 am–10 pm; 15 min kept for OmniDim's queue), move to the AI panel if they change
export const HUMAN_HOURS = { start: "09:30", end: "22:00" };
// ── Live handoff (client, 7 Dec 2026): a warm lead is transferred mid-call to a rep logged in on a line right now ──
// No rep on a line → "team": the agent uses OmniDim's transfer list. Outside the team's hours → null, the agent closes. A missed transfer can't be detected (the carrier sends
// no result), so the lead is G for that rep, due now, before the transfer starts.
export const HANDOFF_MSG = "जी, मैं आपको अभी हमारे guitar counsellor से connect कर रही हूँ, कृपया line पर बने रहिए।";
export async function liveHandoff(p10: string | null, now = new Date()): Promise<{ number: string; rep: string } | "team" | null> {
  if (!inWindow(now, HUMAN_HOURS.start, shiftTime(HUMAN_HOURS.end, -15))) return null;
  if (!p10 || !isMobile(p10) || !allowed(p10)) return null;
  const me = await omniUser();
  // only a lead OmniDim is calling right now gets its status changed (new and follow-up calls both lock it to OmniDim)
  const lead = (await pool.query("SELECT id, assigned_to FROM leads WHERE phone10 = $1 AND locked_by = $2 AND locked_until > NOW()", [p10, me.id])).rows[0];
  // a connected session is a rep active in the last 45 min (lineSession tidy ends idle ones); skip anyone handed a
  // call in the last 5 min (likely still on it); the lead's own rep first, then whoever got the fewest today
  // in the AI calling hours always the team's transfer list (client, 9 Dec 2026): a rep left logged in got calls after leaving
  const { rows: [r] } = inWindow(now, aiConfig().start, aiConfig().end) ? { rows: [] as any[] } : await pool.query(
    `SELECT ls.employee_id, e.name, ls.calling_number,
       (SELECT count(*) FROM lead_interactions i WHERE i.kind = 'system' AND i.meta->>'handoff_to' = ls.employee_id::text AND i.created_at > NOW() - INTERVAL '12 hours') AS today
     FROM line_sessions ls JOIN employees e ON e.id = ls.employee_id
     WHERE ls.status = 'connected' AND ls.calling_number IS NOT NULL AND e.id <> $1
       AND NOT EXISTS (SELECT 1 FROM lead_interactions i WHERE i.kind = 'system' AND i.meta->>'handoff_to' = ls.employee_id::text AND i.created_at > NOW() - INTERVAL '5 minutes')
     ORDER BY (ls.employee_id = $2::uuid) IS TRUE DESC, today, random() LIMIT 1`, [me.id, lead?.assigned_to ?? null]);
  const num = r ? phone10(r.calling_number) : null;
  const rep = r && num && num !== phone10(aiConfig().did) ? r : null;
  if (lead) {
    const to = rep ? rep.name : "the team's transfer numbers";
    await note(lead.id, "system", `Live transfer from the AI call to ${to}. If it didn't reach anyone, call back now.`, { source: "omnidim", handoff_to: rep?.employee_id ?? "team" }, me.id);
    await setCode(lead.id, aiConfig().codes.interested, now, `OmniDim: interested, transferred live to ${to}.`);
    await pool.query("UPDATE leads SET ai_status = 'interested', assigned_to = CASE WHEN $3::uuid IS NOT NULL AND (assigned_to IS NULL OR assigned_to = $2) THEN $3 ELSE assigned_to END WHERE id = $1",
      [lead.id, me.id, rep?.employee_id ?? null]);
  }
  // no rep on a line (the evenings): OmniDim's own transfer list (primary + backups, set in its dashboard) takes it
  return rep ? { number: `+91${num}`, rep: rep.name } : "team";
}

// what they wanted, from OmniDim's summary, so the rep knows before dialling
const ev0 = (p: any) => (p.call_report?.summary ? `: ${String(p.call_report.summary).slice(0, 300)}` : "");
const humanAvailable = (at: Date) => (inWindow(at, HUMAN_HOURS.start, shiftTime(HUMAN_HOURS.end, -15)) ? "yes" : "no");


type FollowUpLead = { id: string; lead_code: string; name: string | null; phone10: string; has_guitar: boolean | null };
export async function queueFollowUp(l: FollowUpLead, lastCall: string, slot: string): Promise<string> {
  const { line_id } = await addContact({
    to_number: `+91${l.phone10}`,
    custom_variables: { customer_name: cleanName(l.name), has_guitar: l.has_guitar ? "yes" : "no", call_type: "followup", last_call: lastCall, slot,
      human_available: humanAvailable(new Date()), opening: OPENING.followup(lastCall) },
    metadata: { lead_id: l.id, lead_code: l.lead_code },
  });
  await note(l.id, "system", FOLLOW_UP_NOTE, { source: "omnidim", line_id, last_call: lastCall, slot }, (await omniUser()).id);
  return line_id;
}

/**
 * Runs after each payment check (every 10 min): one follow-up call per lead the AI sent the link to 3+ hours ago
 * (within 3 days) that still hasn't paid, is still OmniDim's (assigned to it, no rep call saved since) and is in
 * a "call back" status. Never twice for a lead. Inside the calling hours only.
 */
export async function followUps(now = new Date()): Promise<number> {
  await loadAiSettings();
  const c = aiConfig();
  if (!c.enabled || saved.followup === false || !inWindow(now, c.start, c.end)) return 0;
  const codes = await getCodes();
  const callback = Object.keys(codes).filter((k) => codes[k].role === "callback");
  const me = await omniUser();
  const { rows } = await pool.query(
    `SELECT l.id, l.lead_code, l.name, l.phone10, l.has_guitar, l.preferred_class_time, s.at AS sent_at
     FROM leads l
     JOIN LATERAL (SELECT max(i.created_at) AS at FROM lead_interactions i
                   WHERE i.lead_id = l.id AND i.kind = 'ai_call' AND i.meta->'omnidim'->>'whatsapp_tool' = 'sent') s ON TRUE
     WHERE s.at BETWEEN $1::timestamptz - INTERVAL '3 days' AND $1::timestamptz - INTERVAL '3 hours'
       -- still OmniDim's: a lead handed to the reps (asked for a person, no answer, a rep took it) is theirs to chase
       AND l.current_code = ANY($3) AND l.assigned_to = $2
       AND NOT EXISTS (SELECT 1 FROM lead_interactions r WHERE r.lead_id = l.id AND r.kind = 'call_outcome' AND r.employee_id <> $2 AND r.created_at > s.at)
       AND NOT EXISTS (SELECT 1 FROM lead_interactions f WHERE f.lead_id = l.id AND f.kind = 'system' AND f.note = $4)
     ORDER BY s.at LIMIT 10`, [now, me.id, callback, FOLLOW_UP_NOTE]);
  let n = 0;
  for (const l of rows) {
    if (!isMobile(l.phone10) || !allowed(l.phone10)) continue;
    // reserved like a first call, so a rep opening it at the same moment wins cleanly
    const { rowCount } = await pool.query(
      `UPDATE leads SET locked_by = $2, locked_until = $3::timestamptz + INTERVAL '1 hour'
       WHERE id = $1 AND assigned_to = $2 AND (locked_by IS NULL OR locked_by = $2 OR locked_until < $3)`, [l.id, me.id, now]);
    if (!rowCount) continue;
    try {
      await queueFollowUp(l, spokenWhen(l.sent_at, now), spokenSlot(l.preferred_class_time));
      n++;
    } catch (e) {
      console.error(`[ai] follow-up for ${l.lead_code} not queued: ${(e as Error).message}`);
      await pool.query("UPDATE leads SET locked_by = NULL, locked_until = NULL WHERE id = $1 AND locked_by = $2", [l.id, me.id]);
    }
  }
  return n;
}

export function startAiJobs() {
  const at = async (key: string, hhmm: string, now: Date, run: () => Promise<unknown>) => {
    const day = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
    if (!inWindow(now, hhmm, "23:59")) return;
    // claim today's run in one statement: only one tick (or process) gets it
    const { rowCount } = await pool.query(
      `INSERT INTO pay_settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW() WHERE pay_settings.value <> EXCLUDED.value`,
      [`ai_job_${key}`, JSON.stringify(day)]);
    if (rowCount) await run().catch((e) => console.error(`[ai] ${key} failed: ${(e as Error).message}`));
  };
  const tick = async () => {
    await loadAiSettings().catch((e) => console.error(`[ai] settings not read: ${(e as Error).message}`));
    const now = new Date();
    const c = aiConfig();
    if (!c.enabled) return;
    void at("balance", shiftTime(c.start, -60), now, () => balanceCheck()).catch(() => {});
    if (c.catchUp) void at("catchup", c.start, now, () => catchUpNight(now)).catch(() => {});
    if (saved.rep_retry !== false) void at("repretry", c.start, now, () => retryRepNoAnswers(now)).catch(() => {});
    void at("close", shiftTime(c.end, 30), now, async () => {
      const r = await eveningClose(now);
      const to = alertTo();
      if (to.length) await sendMail({ to, subject: `CallFlow AI calls ${r.summary.day}: ${r.summary.interested} interested, ${r.summary.called} called`, text: summaryText(r.summary) });
    }).catch(() => {});
  };
  setInterval(() => void tick(), 60_000).unref();
  console.log("[ai] daily jobs on (balance check before calling opens, close + summary after it ends; times from the AI settings)");
}

