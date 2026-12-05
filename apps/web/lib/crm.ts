import { api } from "@/lib/api";

// CRM prototype: feature flag, outcome codes and the shapes returned by /api/v1/crm.
// The whole CRM UI is hidden unless NEXT_PUBLIC_CRM_ENABLED=true (inlined at build time).
export const CRM_ENABLED = process.env.NEXT_PUBLIC_CRM_ENABLED === "true";

// The sheet's status letters (one capital letter each). Which exist, and the label and role of each,
// are set by the owner in CRM Settings (/crm/config); the owner can add letters.
export const CODE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
export type Code = string;
/** A new lead shows as this code: the school website's code for New (client, 2 Dec 2026; set to "Not used", so never picked). */
export const NEW_CODE = "Z";
export type Role = "retry" | "callback" | "paid" | "closed" | "other" | "unused";
export type CodeSetting = { label: string; role: Role; hours?: number; next_day_at?: string; description?: string; color?: string };
/** Text colour that stays readable on a picked code colour: dark on light colours, white on dark ones. */
export const inkOn = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 170 ? "#2b2118" : "#fff";
};
export type CodeMeta = CodeSetting & { code: Code; kind: Role; rule: string };
export const ROLE_LABEL: Record<Role, string> = {
  retry: "No contact · follow-up only if the rep sets one", callback: "Talked · rep sets the follow-up",
  paid: "Converted (paid)", closed: "Closed · no more calls", other: "Other (write what it does)", unused: "Not used",
};
const ruleText = (s: CodeSetting) =>
  s.role === "retry" ? "No contact · follow-up only if the rep sets a date and time"
  : s.role === "other" ? s.description || "Other" : ROLE_LABEL[s.role];
/** The codes in the settings, A→Z. */
export const codeList = (codes?: Record<Code, CodeSetting>): CodeMeta[] =>
  Object.keys(codes ?? {}).sort().map((code) => {
    const s = codes![code];
    return { ...s, code, kind: s.role, rule: ruleText(s) };
  });
export const MIN_NOTE = 15;
/** Same window as the server: a follow-up is "due" 15 min either side of its time. */
export const DUE_WINDOW_MS = 15 * 60_000;

export const STATUS_LABEL: Record<string, string> = {
  new: "New", retry: "Retry", callback: "Callback", converted: "Converted", dnc: "Do not call", dropped: "Dropped",
};
/** What the client calls the lead's state: "New", "Dropped", else the last outcome's label. */
export const statusLabel = (l: { status: string; current_code: Code | null }, m?: CodeMeta) =>
  l.status === "new" || l.status === "dropped" || !l.current_code ? STATUS_LABEL[l.status] ?? l.status : m?.label ?? `Code ${l.current_code}`;

/** "9465658112" → "94656 58112", easy to read out while dialling. */
export const groupPhone = (p: string) => (p?.length === 10 ? `${p.slice(0, 5)} ${p.slice(5)}` : p ?? "");

const IST = "Asia/Kolkata";
export const fmtWhen = (d: string | Date | null | undefined) => {
  if (!d) return "—";
  const dt = new Date(d);
  const day = dt.toLocaleDateString("en-GB", { timeZone: IST, day: "2-digit", month: "short" });
  const today = new Date().toLocaleDateString("en-GB", { timeZone: IST, day: "2-digit", month: "short" });
  const time = dt.toLocaleTimeString("en-US", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true });
  return day === today ? `Today ${time}` : `${day} ${time}`;
};
export const fmtAgo = (d: string | Date | null | undefined, now = Date.now()) => {
  if (!d) return "—";
  const m = Math.round((now - new Date(d).getTime()) / 60_000);
  if (Math.abs(m) < 60) return m >= 0 ? `${m} min ago` : `in ${-m} min`;
  const h = Math.round(m / 60);
  if (Math.abs(h) < 24) return h >= 0 ? `${h} h ago` : `in ${-h} h`;
  return fmtWhen(d);
};

/** A lead's Amount as the sheet shows it (client, 17 Nov 2026): ₹299, "Free" for ₹0, blank when there is none. */
export const leadAmount = (a: string | number | null | undefined) => (a == null || a === "" ? "" : Number(a) === 0 ? "Free" : `₹${Number(a)}`);
/** The amount box's text → what is saved: empty = blank (null), 0 = Free. */
export const amountInput = (s: string) => (s.trim() === "" ? null : Number(s));

export type LastCall = { id: string; duration_secs: number; called_at: string; has_audio: boolean } | null;
export type LeadRow = {
  id: string; lead_code: string; name: string; phone10: string; source: string | null; campaign: string | null;
  status: string; current_code: Code | null; attempts: number; last_contacted_at: string | null; next_followup_at: string | null;
  created_at: string; amount: string | null; tags: string[];
  locked_by: string | null; locked_by_name: string | null; callback_set_by_name: string | null;
  assigned_to?: string | null; assigned_to_name?: string | null; has_guitar: boolean | null; version: number;
  /** the Meta form's "preferred class time" answer (client, 16 Nov 2026) */
  preferred_class_time: string | null;
  /** how many times this number came in: first enquiry + re-enquiries (client, 17 Nov 2026) */
  times_seen: number;
  last_call: LastCall; bucket?: "due_now" | "overdue" | "new" | "retry" | "later";
  /** what the after-5pm AI did (client, 1 Dec 2026): queued = OmniDim has it; null = never sent to it */
  ai_status?: string | null;
};
/** OmniDim (the after-5pm AI) holds this lead until its call is done: shown as the representative meanwhile */
export const aiHolding = (l: Pick<LeadRow, "ai_status" | "locked_by_name">) => l.ai_status === "queued" && l.locked_by_name?.toLowerCase() === "omnidim";

export type QueueResponse = {
  server_now: string;
  counts: Record<string, number>;
  sections: Record<"due_now" | "overdue" | "new" | "retry" | "later", LeadRow[]>;
  kpis: { due_now: number; overdue: number; total: number; new_leads: number; due_today: number; converted: number };
};

export type CallInfo = {
  id: string; called_at: string; duration_secs: number; direction: string; employee_id: string | null; employee_name: string | null;
  keep_audio: boolean;
  audio_urls: { opus: string; mp3: string } | null; audio_format: string | null; audio_state: "ok" | "expired" | "missing";
};
export type TimelineEntry =
  | { type: "interaction"; at: string; id: string; kind: "call_outcome" | "system" | "reenquiry" | "ai_call" | "whatsapp"; code: Code | null; reason: string | null; employee_id: string | null;
      note: string | null; next_followup_at: string | null; employee_name: string | null;
      meta: Record<string, unknown> | null; call: CallInfo | null }
  | { type: "call"; at: string; call: CallInfo };
export type LeadDetail = {
  lead: LeadRow & { email: string | null; phone_raw: string;
    version: number; locked_until: string | null; updated_by_name: string | null; external_id: string | null };
  timeline: TimelineEntry[];
  server_now: string;
};
export type CrmConfig = {
  reps: { id: string; name: string; color?: string | null }[];
  retry_rules: { invalid?: { never?: boolean }; max_attempts?: number };
  codes: Record<Code, CodeSetting>;
};
export type CrmMe = { permissions: string[]; is_owner: boolean };

export type WatiTemplate = { name: string; header: string; body: string; footer: string; buttons: string[]; params: { name: string; sample: string }[] };
export type WatiTemplates = { configured: boolean; dry_run: boolean; inbox: boolean; templates: WatiTemplate[] };
/** `{{name}}` / `{{1}}` filled in, as the server does it; an empty variable stays visible in the preview. */
export const fillTemplate = (body: string, values: Record<string, string>) =>
  body.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => values[k] || m);

/**
 * Opens the lead's chat in WATI in a new tab. The tab is opened before the address is known,
 * because a tab opened after waiting for the server is blocked as a pop-up.
 * A number that has never chatted has no conversation yet: WATI's inbox opens instead and the number is
 * copied, so a new chat can be started with + (New chat). Returns that hint, or null when the chat itself opened.
 */
export async function openWati(leadId: string): Promise<string | null> {
  const tab = window.open("", "_blank");
  try {
    const { url, found, phone } = await api.get<{ url: string; found: boolean; phone: string }>(`/crm/leads/${leadId}/wati-link`);
    if (tab) tab.location.href = url; else window.location.href = url;
    if (found) return null;
    navigator.clipboard?.writeText(phone).catch(() => {});
    return `No chat with ${phone} in WATI yet. The number is copied: press + (New chat) in WATI and paste it.`;
  } catch (e) {
    tab?.close();
    throw e;
  }
}
