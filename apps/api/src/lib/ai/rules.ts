// After-5pm AI calling (client, 1 Dec 2026; docs/ai-after5pm/): the pure rules, unit-tested in rules.test.ts.
import { phone10 } from "../crm/phone";

const IST_OFFSET_MS = 330 * 60_000;
const minutesOf = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
/** Minutes since midnight IST, whatever the server's own time zone. */
export const istMinutes = (d: Date) => { const t = new Date(d.getTime() + IST_OFFSET_MS); return t.getUTCHours() * 60 + t.getUTCMinutes(); };
/** start ≤ now < end, IST. */
export const inWindow = (d: Date, start: string, end: string) => { const m = istMinutes(d); return m >= minutesOf(start) && m < minutesOf(end); };

/** The next day at `at` IST, skipping Sunday (the reps' day off): "call me later" and "no answer" go to the reps then. */
export function nextMorning(d: Date, at: string): Date {
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const day = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1));
  if (day.getUTCDay() === 0) day.setUTCDate(day.getUTCDate() + 1);
  return new Date(day.getTime() + minutesOf(at) * 60_000 - IST_OFFSET_MS);
}

/** An Indian mobile, the only numbers the AI calls or messages. */
export const isMobile = (p: string | null | undefined): p is string => !!p && /^[6-9]\d{9}$/.test(p);

const JUNK = new Set(["test", "testing", "na", "nil", "none", "abc", "xyz", "asdf", "name", "user", "unknown", "dr", "mr", "mrs", "ms", "sir", "madam"]);
/**
 * The first name for the greeting "नमस्ते {{customer_name}} जी": first real word, letters only (Latin or Devanagari),
 * title case. Junk or under 2 letters → "" (the greeting reads "नमस्ते जी"). Never undefined: OmniDim would speak
 * the placeholder.
 */
export function cleanName(raw: string | null | undefined): string {
  const words = String(raw ?? "").normalize("NFC").split(/[\s.,_\-/]+/)
    .map((w) => w.replace(/[^A-Za-zऀ-ॿ]/g, "")).filter(Boolean);
  const w = words.find((x) => !JUNK.has(x.toLowerCase())) ?? "";
  if (w.length < 2 || JUNK.has(w.toLowerCase())) return "";
  return /^[A-Za-z]/.test(w) ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w;
}

/**
 * Where the WhatsApp goes (the agent's tool call): the number the customer gave, else the number we called, i.e.
 * whichever of from/to isn't our own calling number.
 */
export function pickTarget(b: { whatsapp_number?: unknown; from_number?: unknown; to_number?: unknown }, did: string): string | null {
  const given = phone10(String(b.whatsapp_number ?? ""));
  if (isMobile(given)) return given;
  const ours = phone10(did);
  for (const n of [b.to_number, b.from_number]) {
    const p = phone10(String(n ?? ""));
    if (isMobile(p) && p !== ours) return p;
  }
  return null;
}

export type AiOutcome = "retrying" | "pending" | "unreachable" | "interested" | "follow_up" | "not_interested" | "unclear";
type Payload = {
  call_status?: string; low_interaction?: boolean;
  retry?: { will_retry?: boolean | "pending"; status?: string } | null;
  call_report?: { extracted_variables?: Record<string, unknown> | null; full_conversation?: string | null } | null;
};
// the agent talked to an answering machine: OmniDim still says "completed" (6 Dec 2026, voicemail detection is a paid add-on)
const VOICEMAIL = /record your message|finished recording|after the (tone|beep)|voice ?mail|(trying to reach|calling) is not available/i;
/** an extracted answer that says something (not "NA" / "Not provided"…) */
export const realValue = (v: unknown) => {
  const s = String(v ?? "").trim().toLowerCase();
  return !!s && !/^(na|n\/a|none|null|nil|unclear|not provided|not mentioned|not specified|no|-)\.?$/.test(s) && !s.startsWith("not provided");
};

/**
 * One post-call webhook → what it means for the lead. OmniDim's retry decision comes first (a short "completed" call
 * can still be retried); then the extracted lead_interest, which comes back as a sentence, e.g. "Not interested in
 * the online trial; interested only in offline classes."
 */
export function classifyAiOutcome(p: Payload): AiOutcome {
  const r = p.retry;
  if (r && (r.will_retry === true || ["queued", "scheduled", "callback"].includes(String(r.status)))) return "retrying";
  if (r && (r.will_retry === "pending" || r.status === "pending")) return "pending";
  if (p.call_status !== "completed" || VOICEMAIL.test(p.call_report?.full_conversation ?? "")) return "unreachable";
  const ev = p.call_report?.extracted_variables ?? {};
  // "Not provided" says nothing: it is not "not interested" (6 Dec 2026)
  const t = realValue(ev.lead_interest) ? String(ev.lead_interest).trim().toLowerCase() : "";
  if (/^not\b|\bnot\s+interested\b|\bno interest\b|\buninterested\b/.test(t)) return "not_interested";
  if (/needs? (more )?time|\blater\b|\bthink|\bbaad m|\bcall ?back\b|\bfollow[- ]?up\b|\bfamily\b/.test(t) || realValue(ev.follow_up_time)) return "follow_up";
  if (/\binterested\b/.test(t)) return "interested";
  return "unclear";
}

export const BOOKING_TOOL = "send_trial_booking_whatsapp";
/** What the WhatsApp tool did on this call, from call_report.tool_calls: "sent", "failed" or "not called". */
export function toolResult(p: { call_report?: { tool_calls?: { name?: string; status?: string; output?: any }[] } | null }): "sent" | "failed" | "not called" {
  // OmniDim reports it as "call_send_trial_booking_whatsapp" (seen 5 Dec 2026)
  const calls = (p.call_report?.tool_calls ?? []).filter((c) => c.name === BOOKING_TOOL || c.name === `call_${BOOKING_TOOL}`);
  if (!calls.length) return "not called";
  return calls.some((c) => c.status === "success" && (c.output?.response?.status ?? c.output?.status) === "sent") ? "sent" : "failed";
}

// ── Follow-up call wording (client, 6 Dec 2026): times the agent says aloud, in Hinglish, IST ──
// in Devanagari: the agent's voice reads Hindi in Roman letters as English (6 Dec 2026)
const partOfDay = (h: number) => (h < 5 ? "रात" : h < 12 ? "सुबह" : h < 16 ? "दोपहर" : h < 19 ? "शाम" : "रात");
const h12 = (h: number) => h % 12 || 12;
/** When we spoke: "आज दोपहर 12-1 बजे के around", "कल शाम 5-6 बजे के around". */
export function spokenWhen(at: Date, now: Date): string {
  const a = new Date(at.getTime() + 330 * 60_000), n = new Date(now.getTime() + 330 * 60_000);
  const days = Math.round((Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate())) / 86_400_000);
  const h = a.getUTCHours();
  return `${days <= 0 ? "आज" : days === 1 ? "कल" : `${days} दिन पहले`} ${partOfDay(h)} ${h12(h)}-${h12(h + 1)} बजे के around`;
}
/** The lead's class slot as the form gives it ("9pm–10pm") said aloud: "रात 9-10 बजे". */
export function spokenSlot(slot: string | null | undefined): string {
  const m = /(\d{1,2})(?::\d\d)?\s*(am|pm)\s*[–—-]\s*(\d{1,2})(?::\d\d)?\s*(am|pm)/i.exec(slot ?? "");
  if (!m) return slot?.trim() || "आपके चुने हुए time";
  return `${partOfDay((+m[1] % 12) + (m[2].toLowerCase() === "pm" ? 12 : 0))} ${m[1]}-${m[3]} बजे`;
}

// the agent's own handover lines (prompt section HUMAN HANDOVER), in Hindi or as it says them in an English call
const HANDOVER = /(team|टीम) से connect|(team|टीम) को forward|call उन्हें forward|management team|मैनेजमेंट टीम|senior counsellor|सीनियर काउंसलर|connect(ing)? you (to|with) (our|the) (management )?team|forward(ed|ing)? (your (call|request|question)|this|it) to (our|the) (management )?team/i;
/** Asked for a person or for something only the team can decide (client, 6 Dec 2026), or OmniDim transferred. */
export const wantsHuman = (p: { hangup_reason?: unknown; call_report?: { full_conversation?: string | null } | null }) =>
  /transfer/i.test(String(p.hangup_reason ?? "")) ||
  String(p.call_report?.full_conversation ?? "").split("\n").some((l) => l.startsWith("LLM:") && HANDOVER.test(l));
