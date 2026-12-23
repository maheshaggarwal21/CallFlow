/**
 * Calls from the CRM through Agentive click-to-call (client, 22 Dec 2026).
 *
 * The rep presses Call on a lead → we ask Agentive to ring the rep → the rep's Agentive panel (embedded in CallFlow by the
 * "CallFlow – Agentive panel embed" Chrome extension) answers → Agentive calls the lead. The browser never talks to Agentive
 * and never sees the keys. State comes from Agentive's signed webhooks, and from a direct read when a call looks stale
 * (local runs get no webhooks). The recording is copied into R2 as a calls row (source 'agentive').
 * Docs: ~/Downloads/callflow/agentive/ (snapshot 22 Dec 2026); field names are from there.
 */
import { randomUUID } from "crypto";
import pool from "../db/pool";
import { claimLock, CrmError, getSetting, releaseLock } from "./crm.service";
import { uploadAudioObject } from "./storage.service";
import { phone10 as toPhone10, isFullPhone10 } from "../lib/crm/phone";
import { DEFAULT_DIALER, dialerBlock, slotCodes, stateOf, verifySignature, withLegacySlots, type DialerSettings } from "../lib/agentive";
export { verifySignature };

const BASE = process.env.AGENTIVE_API_BASE || "https://api.agentive.co.in/api/public/v1";
const KEY = () => process.env.AGENTIVE_API_KEY ?? "";
const SECRET = () => process.env.AGENTIVE_SECRET_KEY ?? "";
export const agentiveEnabled = () => process.env.AGENTIVE_ENABLED === "true";
// 45 s: longer than the panel's own 36 s auto-answer, so a call still connects if the extension's instant answer misses
const RING_SEC = Math.min(60, Math.max(10, Number(process.env.AGENTIVE_RING_TIMEOUT_SEC) || 45));

/** Agentive's error envelope; branch on errorCode, never on the text. */
export class AgentiveError extends Error {
  constructor(public status: number, public errorCode: string, message: string, public retryAfterSec: number | null = null) { super(message); }
}

async function call<T = any>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  if (!KEY() || !SECRET()) throw new AgentiveError(503, "not_configured", "Agentive keys are not set on the server");
  const headers: Record<string, string> = { "x-api-key": KEY(), "x-api-secret": SECRET() };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  // redirect "manual": the keys must never follow a redirect to another host
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(10_000) });
  const j: any = await r.json().catch(() => ({}));
  // the message carries Agentive's own words, `details` included (for number_flood it says WHICH limit tripped: the 10 minutes or the day)
  if (!r.ok) throw new AgentiveError(r.status, String(j.error_code ?? `http_${r.status}`), [j.error, j.details].filter((x, i, a) => x && a.indexOf(x) === i).join(" | ") || `Agentive answered ${r.status}`, j.retry_after_sec ?? null);
  return j;
}

// ── Team members (cached: readiness checks must not spend the 120 reads a minute) ──
type Member = { id: number; email: string; name: string; calling_mode: string; ringable_now: boolean; not_ringable_reason: string | null; can_click_to_call: boolean };
let members: { at: number; list: Member[] } | null = null;
let inflight: Promise<Member[]> | null = null;
/** The seat list, at most `maxAgeMs` old. Concurrent callers share one request to Agentive, and a failed read serves the previous list (reads are 120 a minute for the whole account). */
async function listMembers(maxAgeMs = 20_000): Promise<Member[]> {
  if (members && Date.now() - members.at < maxAgeMs) return members.list;
  inflight ??= call("GET", "/members")
    .then((j) => { members = { at: Date.now(), list: j.data ?? j.members ?? [] }; return members.list; })
    // a failed read serves the previous list, but only for 2 minutes: after that the failure must show (a stale "signed in" hid that Agentive had switched calling off)
    .catch((e) => { if (members && Date.now() - members.at < 120_000) return members.list; throw e; })
    .finally(() => { inflight = null; });
  return inflight;
}

/** The Agentive member a CallFlow user is: employees.agentive_member_id, else the same email. */
async function memberOf(employeeId: string, maxAgeMs?: number): Promise<Member | null> {
  const { rows: [e] } = await pool.query("SELECT email, role, agentive_member_id FROM employees WHERE id = $1", [employeeId]);
  if (!e) return null;
  const list = await listMembers(maxAgeMs);
  const m = list.find((x) => e.agentive_member_id ? x.id === e.agentive_member_id : x.email?.toLowerCase() === String(e.email ?? "").toLowerCase());
  if (!m || e.agentive_member_id) return m ?? null; // a seat the Super Admin saved on the user is trusted
  // an email-only match must not let a lower rank call as a higher rank's seat (an Admin editing a User's email to the owner's seat email)
  const { rows: higher } = await pool.query(
    `SELECT 1 FROM employees WHERE id <> $1 AND status = 'active' AND (agentive_member_id = $2 OR (agentive_member_id IS NULL AND lower(email) = lower($3)))
       AND CASE role WHEN 'owner' THEN 3 WHEN 'admin' THEN 2 ELSE 1 END > CASE $4::text WHEN 'owner' THEN 3 WHEN 'admin' THEN 2 ELSE 1 END LIMIT 1`,
    [employeeId, m.id, m.email ?? "", e.role]);
  return higher.length ? null : m;
}

// ── Linking a CallFlow user to an Agentive seat (Users form, Super Admin; client, 22 Dec 2026) ──
const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const RANK: Record<string, number> = { owner: 3, admin: 2, employee: 1 };

/** Who may set a user's seat: the Super Admin for anyone; an Admin only for a rank below their own (a User). */
export async function assertCanManageSeat(actor: { sub: string; role: string }, employeeId: string) {
  if (actor.role === "owner") return;
  if (actor.role !== "admin") throw new CrmError(403, "Only an Admin or Super Admin can change this.");
  const { rows: [target] } = await pool.query("SELECT role FROM employees WHERE id = $1", [employeeId]);
  if (!target) throw new CrmError(404, "User not found");
  if ((RANK[target.role] ?? 1) >= RANK.admin) throw new CrmError(403, "You can set this only for a User, not for an Admin or Super Admin.");
}

/** The Agentive seats, who holds each, this user's current link (saved or by email) and a same-name suggestion. */
export async function seatsFor(employeeId: string, actorRole = "owner") {
  const list = await listMembers();
  const { rows } = await pool.query("SELECT id, name, email, role, agentive_member_id FROM employees WHERE status = 'active' OR id = $1", [employeeId]);
  const me = rows.find((r) => r.id === employeeId);
  if (!me) throw new CrmError(404, "User not found");
  // the same rule memberOf() uses to decide who a user calls as: the saved seat, else the same email
  const resolves = (r: (typeof rows)[number], m: Member) => r.agentive_member_id ? r.agentive_member_id === m.id : !!norm(r.email) && norm(r.email) === norm(m.email);
  const seats = list.map((m) => {
    const others = rows.filter((r) => r.id !== employeeId && resolves(r, m)); // a seat can have several users now: look at all of them
    // sharing a seat with an Admin or the Super Admin is for the Super Admin only (an Admin could otherwise call as their identity)
    const locked = actorRole !== "owner" && others.some((r) => (RANK[r.role] ?? 1) >= RANK.admin);
    return { id: m.id, name: m.name, email: m.email, taken_by: others.length ? others.map((r) => r.name).join(", ") : null, locked };
  });
  const mine = list.find((m) => resolves(me, m));
  const current = mine ? { member_id: mine.id, how: me.agentive_member_id ? "saved" : "email" } : null;
  const suggested = current ? null : seats.find((s) => !s.taken_by && norm(s.name) === norm(me.name))?.id ?? null;
  return { seats, current, suggested };
}

/** Save (or clear) the seat on a user. A seat may be used by more than one CallFlow user (client, 22 Dec 2026); Agentive allows one call at a time per seat. */
export async function linkSeat(actor: { role: string }, employeeId: string, memberId: number | null) {
  if (memberId !== null) {
    const s = await seatsFor(employeeId, actor.role);
    const seat = s.seats.find((x) => x.id === memberId);
    if (!seat) throw new CrmError(400, "That Agentive seat doesn't exist");
    if (seat.locked) throw new CrmError(403, "Only the Super Admin can give a user a seat that an Admin or the Super Admin uses.");
  }
  await pool.query("UPDATE employees SET agentive_member_id = $2 WHERE id = $1", [employeeId, memberId]);
  return seatsFor(employeeId, actor.role);
}

const NOT_RINGABLE: Record<string, string> = {
  no_device: "Your Agentive panel is not signed in. Open it in CallFlow and sign in.",
  offline: "You are Offline in Agentive. Set yourself Available.",
  on_break: "You are on a break in Agentive. Set yourself Available.",
  on_call: "You are already on a call.",
  cooldown: "Paused for a few seconds after a missed ring. Try again shortly.",
};
export const notRingableText = (reason: string | null) => (reason && NOT_RINGABLE[reason]) || "Agentive can't ring you right now.";

/** `fresh` = accept a seat list at most 4 s old instead of 20 s: the sidebar asks for it right after a call ends and while the seat is on a call.
 *  It can never force a new read more than once every 4 s for the whole server, whoever asks. */
export async function ready(employeeId: string, fresh = false) {
  let m: Member | null;
  try { m = await memberOf(employeeId, fresh ? 4_000 : undefined); }
  catch (e) {
    // Agentive answers 403 feature_disabled when calling is switched off on the ACCOUNT (not the rep): say so
    if (e instanceof AgentiveError && e.errorCode === "feature_disabled") return { linked: true, ringable: false, reason: "Agentive has switched off calling for the account. Tell the owner to contact Agentive.", code: "feature_disabled", mode: null };
    throw e;
  }
  if (!m) return { linked: false, ringable: false, reason: "Your Agentive login isn't linked to CallFlow. Ask the owner.", code: "not_linked", mode: null };
  if (!m.can_click_to_call) return { linked: true, ringable: false, reason: "Your Agentive seat can't place calls. Ask the owner.", code: "cannot_call", mode: m.calling_mode };
  // code = Agentive's not_ringable_reason (no_device = the panel isn't signed in), for the sidebar light
  return { linked: true, ringable: m.ringable_now, reason: m.ringable_now ? null : notRingableText(m.not_ringable_reason), code: m.ringable_now ? null : m.not_ringable_reason ?? "unknown", mode: m.calling_mode };
}

// ── Start a call ──
const START_ERRORS: Record<string, string> = {
  member_unavailable: "Open the Agentive panel and set yourself Available.",
  member_on_call: "Your Agentive line is busy with another call (an incoming one, or one from the panel). Finish it, then call again.",
  member_cooldown: "Paused after missed rings. Try again in a little while.",
  member_limit: "Your call limit for now is reached (60 an hour, 300 a day).",
  number_flood: "This number was called too recently. Try later.",
  concurrency_limit: "All lines are busy. Try again in 30 seconds.",
  network_busy: "The phone network is busy. Try again in a moment.",
  insufficient_balance: "The Agentive account balance is too low. Tell the owner.",
  number_blocked: "This number can't be called (DND or blocked).",
  outbound_blocked: "Calling is switched off on the Agentive account. Tell the owner.",
  verification_required: "Calling is switched off on the Agentive account. Tell the owner.",
  member_cannot_call: "Your Agentive seat can't place calls. Tell the owner.",
  invalid_number: "This lead's phone number isn't valid. Fix it first.",
  international_not_supported: "This lead's phone number isn't valid. Fix it first.",
  feature_disabled: "Calling isn't switched on yet. Tell the owner.",
};

type User = { sub: string; name: string };

export async function startCall(leadId: string, user: User) {
  const m = await memberOf(user.sub);
  if (!m) throw new CrmError(409, "Your Agentive login isn't linked to CallFlow. Ask the owner.");
  const { rows: [busy] } = await pool.query("SELECT id FROM agentive_calls WHERE employee_id = $1 AND state NOT IN ('ended','failed_to_start') AND created_at > NOW() - interval '2 hours'", [user.sub]);
  if (busy) throw new CrmError(409, "You're already on a call.", { call_id: busy.id });
  const { rows: [lead] } = await pool.query("SELECT id, name, phone10, status, current_code FROM leads WHERE id = $1", [leadId]);
  if (!lead) throw new CrmError(404, "Lead not found");
  // a closed lead is called only when its status code sits in one of the rep's dialer positions (Codes tab). Z is not a closed code
  // here: it means "new", and the few leads that are closed AND coded Z stay closed.
  if (lead.status === "dnc" && (lead.current_code === "Z" || !slotCodes((await dialerSettingsFor(user.sub)).slots).includes(lead.current_code))) throw new CrmError(409, "This lead is marked Do not call.");
  if (!/^[6-9]\d{9}$/.test(lead.phone10 ?? "")) throw new CrmError(400, "This lead's phone number isn't valid. Fix it first.");
  const lock = await claimLock(leadId, user.sub);
  if (!lock.mine) throw new CrmError(423, `${lock.locked_by_name} is on this lead`, { locked_by: lock.locked_by_name });

  const { rows: [row] } = await pool.query(
    "INSERT INTO agentive_calls (lead_id, employee_id, member_id, phone10) VALUES ($1, $2, $3, $4) RETURNING id",
    [leadId, user.sub, m.id, lead.phone10]);
  try {
    // reference_id is echoed on every event: our row id only, never a name or number
    const j = await call("POST", "/click-to-call", { member_id: m.id, to: lead.phone10, customer_name: String(lead.name ?? "").slice(0, 60) || undefined,
      reference_id: `cf:${row.id}`, ring_timeout_sec: RING_SEC }, randomUUID());
    const c = j.click_to_call ?? j.data ?? {};
    await pool.query("UPDATE agentive_calls SET c2c_id = $2, state = 'member_ringing', mode = $3, updated_at = NOW() WHERE id = $1", [row.id, j.unique_id ?? c.id, c.mode ?? m.calling_mode]);
    members = null; // the rep is busy now
    return { call_id: row.id as string, state: "member_ringing" };
  } catch (e) {
    const code = e instanceof AgentiveError ? e.errorCode : "network_error";
    await pool.query("UPDATE agentive_calls SET state = 'failed_to_start', error_code = $2, ended_at = NOW(), updated_at = NOW() WHERE id = $1", [row.id, code]);
    await releaseLock(leadId, user.sub);
    console.error(`[agentive] start refused: ${code} (HTTP ${e instanceof AgentiveError ? e.status : "-"}) ${e instanceof AgentiveError ? e.message : (e as Error).message}`);
    throw new CrmError(e instanceof AgentiveError && e.status === 429 ? 429 : 409, START_ERRORS[code] ?? "The call could not be started. Try again.", { error_code: code });
  }
}

// ── State ──
/** Apply one click_to_call object (webhook data or a direct read); older sequences are ignored. Returns true when it changed. */
export async function applyCall(c: any): Promise<boolean> {
  const id = String(c?.id ?? "");
  const ref = String(c?.reference_id ?? "");
  const rowId = ref.startsWith("cf:") ? ref.slice(3) : null;
  if (!id.startsWith("c2c_") && !rowId) return false;
  const seq = Number.isInteger(c.sequence) ? c.sequence : 0;
  const state = stateOf(c);
  const { rows: [row] } = await pool.query(
    `UPDATE agentive_calls SET c2c_id = COALESCE(c2c_id, $1), state = $3, mode = COALESCE($4, mode), outcome = $5, ended_by = $6,
       duration_sec = $7, agentive_call_id = COALESCE($8, agentive_call_id), last_sequence = $9,
       ended_at = CASE WHEN $3 = 'ended' THEN COALESCE(ended_at, $10::timestamptz, NOW()) END, updated_at = NOW()
     WHERE (c2c_id = $1 OR id::text = $2) AND last_sequence <= $9 AND state <> 'ended'
     RETURNING id, lead_id, employee_id`,
    [id || null, rowId, state, c.mode ?? null, c.outcome ?? null, c.ended_by ?? null, Number.isFinite(c.duration_sec) ? c.duration_sec : null,
      c.call_id ?? null, seq, c.ended_at ?? null]);
  if (!row) return false;
  // the lead stays the rep's while they talk; on a ring nobody answered it is freed at once, otherwise the outcome save frees it
  if (state === "in_progress") await pool.query("UPDATE leads SET locked_until = NOW() + interval '30 minutes' WHERE id = $1 AND locked_by = $2", [row.lead_id, row.employee_id]);
  if (state === "ended") {
    if (["member_no_answer", "member_declined", "canceled", "failed"].includes(c.outcome)) await releaseLock(row.lead_id, row.employee_id);
    else await pool.query("UPDATE leads SET locked_until = NOW() + interval '5 minutes' WHERE id = $1 AND locked_by = $2", [row.lead_id, row.employee_id]);
  }
  return true;
}

/** The call as the call box shows it. A call not updated for 6 s is read from Agentive (no webhooks locally, or one was lost). */
export async function getCall(callId: string, user: { sub: string; role: string }) {
  const read = () => pool.query(
    `SELECT a.id, a.lead_id, a.employee_id, a.c2c_id, a.state, a.mode, a.outcome, a.duration_sec, a.error_code, a.created_at, a.ended_at, a.updated_at,
            l.name AS lead_name, l.phone10
     FROM agentive_calls a JOIN leads l ON l.id = a.lead_id WHERE a.id = $1`, [callId]).then((r) => r.rows[0]);
  let row = await read();
  if (!row || (row.employee_id !== user.sub && user.role !== "owner")) throw new CrmError(404, "Call not found");
  if (row.c2c_id && !["ended", "failed_to_start"].includes(row.state) && Date.now() - new Date(row.updated_at).getTime() > 6_000) {
    try {
      const j = await call("GET", `/click-to-call/${row.c2c_id}`);
      await pool.query("UPDATE agentive_calls SET updated_at = NOW() WHERE id = $1", [row.id]); // read at most every 6 s
      await applyCall(j.click_to_call ?? j.data ?? j);
      row = await read();
    } catch (e) { console.error(`[agentive] read ${row.c2c_id} failed: ${(e as Error).message}`); }
  }
  const { employee_id: _e, updated_at: _u, ...out } = row;
  return out;
}

/** Hang up, hold or resume one of the rep's own calls. */
export async function control(callId: string, user: User, action: "hangup" | "hold" | "unhold") {
  const { rows: [row] } = await pool.query("SELECT c2c_id, state FROM agentive_calls WHERE id = $1 AND employee_id = $2", [callId, user.sub]);
  if (!row) throw new CrmError(404, "Call not found");
  if (!row.c2c_id || ["ended", "failed_to_start"].includes(row.state)) return { ok: true };
  console.log(`[agentive] ${action} by ${user.name} on ${row.c2c_id} (was ${row.state})`);
  try {
    const j = await call("POST", `/click-to-call/${row.c2c_id}/${action}`, {}, randomUUID());
    if (j.click_to_call ?? j.data) await applyCall(j.click_to_call ?? j.data);
  } catch (e) {
    if (e instanceof AgentiveError && e.status === 409) return { ok: true }; // already over
    throw new CrmError(502, "Agentive didn't take that. Use the button in the panel.");
  }
  return { ok: true };
}

// ── Recordings: copied into R2 as a calls row, so Recordings, the lead history and the 90-day retention all see it ──
const MAX_BYTES = 40 * 1024 * 1024;
async function copyRecording(row: { id: string; c2c_id: string; lead_id: string; employee_id: string; phone10: string; created_at: Date; duration_sec: number | null }) {
  const auth = "Basic " + Buffer.from(`${KEY()}:${SECRET()}`).toString("base64");
  const r = await fetch(`${BASE}/calls/${row.c2c_id}/recording`, { headers: { authorization: auth }, redirect: "manual", signal: AbortSignal.timeout(60_000) });
  if (r.status === 404) {
    const j: any = await r.json().catch(() => ({}));
    if (j.error_code === "recording_expired") await pool.query("UPDATE agentive_calls SET recording_status = 'failed' WHERE id = $1", [row.id]);
    return; // not stored yet: the job tries again
  }
  if (!r.ok) return;
  const body = Buffer.from(await r.arrayBuffer());
  if (!body.length || body.length > MAX_BYTES) return;
  const ext = /wav/.test(r.headers.get("content-type") ?? "") ? "wav" : "ogg";
  const key = `agentive/${new Date(row.created_at).toISOString().slice(0, 10)}/${row.c2c_id}.${ext}`;
  if (!(await uploadAudioObject(key, body, r.headers.get("content-type") ?? "audio/ogg"))) return;
  const secs = row.duration_sec ?? 0;
  // the crm_link_call trigger links the row to the lead and to the rep's saved outcome (same number, same rep, ±30 min)
  const { rows: [c] } = await pool.query(
    `INSERT INTO calls (source, source_file_key, call_direction, caller_phone, called_at, duration_secs, employee_id, lead_id, audio_storage_key, is_misc, misc_reason)
     VALUES ('agentive', $1, 'outbound', $2, $3, $4, $5, $6, $1, $7, $8)
     ON CONFLICT (source_file_key) DO UPDATE SET audio_storage_key = EXCLUDED.audio_storage_key RETURNING id`,
    [key, row.phone10, row.created_at, secs, row.employee_id, row.lead_id, secs < 10, secs < 10 ? "Short duration — possible disconnect" : null]);
  await pool.query("UPDATE agentive_calls SET recording_status = 'copied', calls_id = $2 WHERE id = $1", [row.id, c.id]);
}

/** Every 2 min: copy recordings of ended calls, and close calls that look stuck (a lost webhook). */
async function sweep() {
  const { rows: rec } = await pool.query(
    `SELECT id, c2c_id, lead_id, employee_id, phone10, created_at, duration_sec FROM agentive_calls
     WHERE state = 'ended' AND recording_status = 'none' AND COALESCE(duration_sec, 0) > 0 AND c2c_id IS NOT NULL
       AND ended_at < NOW() - interval '30 seconds' AND ended_at > NOW() - interval '7 days' ORDER BY ended_at LIMIT 20`);
  for (const r of rec) await copyRecording(r).catch((e) => console.error(`[agentive] recording ${r.c2c_id}: ${(e as Error).message}`));
  const { rows: stuck } = await pool.query(
    `SELECT c2c_id FROM agentive_calls WHERE state NOT IN ('ended','failed_to_start') AND c2c_id IS NOT NULL AND updated_at < NOW() - interval '3 minutes' LIMIT 20`);
  for (const s of stuck) {
    try { const j = await call("GET", `/click-to-call/${s.c2c_id}`); await applyCall(j.click_to_call ?? j.data ?? j); }
    catch (e) { console.error(`[agentive] sweep ${s.c2c_id}: ${(e as Error).message}`); }
  }
}

export function startAgentiveJobs() {
  const run = () => sweep().catch((e) => console.error(`[agentive] sweep failed: ${(e as Error).message}`));
  setTimeout(run, 20_000);
  setInterval(run, 120_000);
}

// ── Webhook ──
/** After the signature check. Duplicate deliveries (same event id) are ignored. */
export async function handleWebhook(evt: any) {
  const id = String(evt?.id ?? evt?.event_id ?? "");
  if (!id) return;
  const { rowCount } = await pool.query("INSERT INTO agentive_events (event_id, type, payload) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [id, String(evt.type ?? ""), evt]);
  if (!rowCount) return;
  if (String(evt.type).startsWith("click_to_call.")) await applyCall(evt.data);
  if (evt.type === "recording.available") {
    const d = evt.data ?? {};
    const { rows: [row] } = await pool.query(
      `SELECT id, c2c_id, lead_id, employee_id, phone10, created_at, duration_sec FROM agentive_calls
       WHERE recording_status = 'none' AND c2c_id IS NOT NULL AND (agentive_call_id = $1 OR c2c_id = $2)`, [d.call_id ?? d.id ?? null, d.click_to_call_id ?? null]);
    if (row) await copyRecording(row);
  }
}

// ── Progressive dialer (client, 22 Dec 2026): serves the rep the next lead; the call itself goes through startCall ──
/** A rep's dialer settings: the built-in defaults, then the owner's "Everyone" settings, then this rep's own (Codes tab → Agentive dialer, a rep picked at the top). */
export async function dialerSettingsFor(employeeId: string): Promise<DialerSettings> {
  const [all, own] = await Promise.all([getSetting<Partial<DialerSettings>>("dialer", {}), getSetting<Partial<DialerSettings>>(`dialer_user:${employeeId}`, {})]);
  return { ...DEFAULT_DIALER, ...withLegacySlots(all), ...withLegacySlots(own) };
}

/** Rings this rep started in the last hour and since midnight IST (refused starts don't count). */
async function ringsOf(employeeId: string) {
  const { rows: [r] } = await pool.query(
    `SELECT count(*) FILTER (WHERE created_at > NOW() - interval '1 hour')::int AS hour,
            count(*) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')::int AS day
     FROM agentive_calls WHERE employee_id = $1 AND state <> 'failed_to_start'`, [employeeId]);
  return r as { hour: number; day: number };
}

export async function dialerStatus(employeeId: string) {
  const [s, used] = await Promise.all([dialerSettingsFor(employeeId), ringsOf(employeeId)]);
  return { settings: s, used, blocked: dialerBlock(s, new Date(), used.hour, used.day) };
}

/** Claim and return the rep's next lead: the ticked status codes, in the group order set on the Codes tab. `skip` = leads the rep passed over. */
export async function nextLead(user: { sub: string }, skip: string[]) {
  const { settings: s, used, blocked } = await dialerStatus(user.sub);
  if (blocked) throw new CrmError(409, blocked);
  for (const id of skip) await releaseLock(id, user.sub);
  // Each lead takes the FIRST slot it fits: its status code (a new lead counts as Z, it has no code in the database), or the
  // "overdue" slot when it is a callback more than 15 minutes late. No slot = not called. The slot number is the order.
  const { rows } = await pool.query(
    `WITH c AS (
       SELECT l.id, l.name, l.phone10, l.status, l.next_followup_at, l.created_at,
              -- Z = a new lead only: a closed or joined lead that happens to carry the code Z never matches it
              COALESCE(CASE WHEN l.status = 'new' THEN 'Z' WHEN l.current_code = 'Z' THEN NULL ELSE l.current_code END, '-') AS eff,
              (l.status = 'callback' AND l.next_followup_at < NOW() - interval '15 minutes') AS late
       FROM leads l
       WHERE l.status IN ('new', 'retry', 'callback', 'dnc', 'converted')
         AND (l.status = 'new' OR l.status IN ('dnc', 'converted') OR (l.status = 'callback' AND l.next_followup_at < NOW() + interval '15 minutes')
              OR (l.status = 'retry' AND (l.next_followup_at IS NULL OR l.next_followup_at <= NOW())))
         AND (($3 = 'shared' AND (l.assigned_to IS NULL OR l.assigned_to = $1))
              OR ($3 = 'mine' AND l.assigned_to = $1)
              OR (l.created_at >= $6::date::timestamp AT TIME ZONE 'Asia/Kolkata' AND l.created_at < ($7::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'))
         AND (l.locked_by IS NULL OR l.locked_by = $1 OR l.locked_until < NOW())
         AND l.phone10 ~ '^[6-9][0-9]{9}$'
         AND (l.ai_status IS NULL OR l.ai_status <> 'queued')
         AND l.id <> ALL($4::uuid[])
         AND NOT EXISTS (SELECT 1 FROM agentive_calls a WHERE a.phone10 = l.phone10 AND a.state <> 'failed_to_start'
                         AND a.created_at > NOW() - make_interval(mins => $5))
         AND (SELECT count(*) FROM agentive_calls a WHERE a.phone10 = l.phone10 AND a.created_at > NOW() - interval '1 day') < 10
     ), r AS (
       SELECT c.*, LEAST(array_position($2::text[], c.eff), CASE WHEN c.late THEN array_position($2::text[], 'overdue') END) AS rank FROM c
     ) SELECT id, name, phone10, status FROM r WHERE rank IS NOT NULL
       ORDER BY rank, CASE WHEN status = 'new' THEN NULL ELSE next_followup_at END NULLS LAST, created_at DESC LIMIT 50`,
    [user.sub, s.slots, s.pool, skip, s.min_gap_min, s.old_from, s.old_to]);
  // two reps finishing together: claimLock is one atomic UPDATE, so the loser simply takes the next lead
  for (const l of rows) if ((await claimLock(l.id, user.sub)).mine) return { lead: l as { id: string; name: string | null; phone10: string; status: string }, used };
  return { lead: null, used };
}

// ── Inbound calls (client, 22 Dec 2026): the panel announces who is calling ("Incoming call · 916005371282"); CallFlow finds the lead ──
/** The lead with this number; with `create`, a new one (source "Inbound call") when nobody has it. Never touches an existing lead. */
export async function inboundLead(phone: string, create: boolean) {
  const p10 = toPhone10(phone);
  if (!isFullPhone10(p10)) throw new CrmError(400, "That isn't a 10 digit mobile number.");
  const find = () => pool.query("SELECT id, name, phone10, status, lead_code FROM leads WHERE phone10 = $1", [p10]).then((r) => r.rows[0] ?? null);
  let lead = await find();
  let created = false;
  if (!lead && create) {
    // one statement, so two reps pressing Create at the same moment make one lead
    const r = await pool.query(
      `INSERT INTO leads (name, phone_raw, phone10, source, raw) SELECT '', $1::text, $1::text, 'Inbound call', '{"inbound_call":true}'::jsonb
       WHERE NOT EXISTS (SELECT 1 FROM leads WHERE phone10 = $1::text)`, [p10]);
    created = (r.rowCount ?? 0) > 0;
    lead = await find();
  }
  return { phone10: p10, lead, created };
}
