/** Pure helpers for the Agentive calls (no database), so they can be unit-tested. */
import { createHmac, timingSafeEqual } from "crypto";

/** Our state for an Agentive click_to_call object. */
export function stateOf(c: any): string {
  if (c.active === false || c.outcome) return "ended";
  if (c.on_hold) return "held";
  return String(c.state ?? "member_ringing");
}

/** Agentive's X-Agentive-Signature-V2: t=<unix>,v2=<hex HMAC-SHA256(secret, `${t}.${raw}`)>, at most 300 s old. */
export function verifySignature(header: string | undefined, raw: Buffer, secret: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (secret.length < 32) return false; // never verify with an empty or weak key
  const parts: Record<string, string> = {};
  for (const piece of String(header ?? "").split(",")) {
    const i = piece.indexOf("=");
    if (i > 0) parts[piece.slice(0, i).trim()] = piece.slice(i + 1).trim();
  }
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v2 || Math.abs(nowSec - t) > 300) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex"));
  const given = Buffer.from(parts.v2);
  return given.length === expected.length && timingSafeEqual(given, expected);
}


// ── Progressive dialer (client, 22 Dec 2026): the Codes-tab settings, kept per rep (client, 23 Dec 2026), and the rule for "may a rep be served a lead now" ──
/** The 10 slots, in calling order: a status code (a new lead counts as Z), "overdue" (a callback whose time passed more than 15 minutes ago, the Leads page's Overdue), or empty. */
export const SLOT_COUNT = 10;
export type Slot = string | null;
export type DialerSettings = {
  enabled: boolean; auto_advance: boolean; countdown_sec: number;
  start: string; end: string;                 // dialer hours, IST
  no_hours_limit: boolean;                    // true = the hours above are ignored (calls at any time)
  max_per_hour: number | null; max_per_day: number | null; // per rep; null = no limit of ours (Agentive's own member_limit still answers if it applies)
  min_gap_min: number;                        // the same number is not served again within this many minutes
  pool: "shared" | "mine" | "old";            // shared = unassigned leads + the rep's own; mine = only the rep's own; old = the leads that arrived in the old_days days before old_since, whoever owns them
  old_days: number | null;                    // for pool "old": how many days back the window reaches
  old_since: string | null;                   // for pool "old": the day the owner set it (ISO time). The window is old_since - old_days .. old_since; leads that arrive later are not in it
  slots: Slot[];                              // SLOT_COUNT entries: which status goes in which position. The position is the calling order; a status in no slot is never called.
};
export const DEFAULT_DIALER: DialerSettings = {
  enabled: false, auto_advance: false, countdown_sec: 10, start: "09:00", end: "21:00", no_hours_limit: false, max_per_hour: null, max_per_day: null,
  min_gap_min: 30, pool: "shared", old_days: null, old_since: null,
  slots: ["overdue", "G", "D", "E", "Z", "A", null, null, null, null],
};
/** A row saved before the ten slots existed carried `serve_codes`: keep which codes it allowed, so an earlier exclusion is not lost. */
export function withLegacySlots<T extends { slots?: unknown; serve_codes?: unknown }>(row: T): T {
  if (row.slots || !Array.isArray(row.serve_codes)) return row;
  const codes = (row.serve_codes as unknown[]).filter((c): c is string => typeof c === "string" && /^[A-Z]$/.test(c)).slice(0, SLOT_COUNT - 1);
  return { ...row, slots: ["overdue", ...codes, ...Array(SLOT_COUNT - 1 - codes.length).fill(null)] };
}
/** The status codes a rep's slots hold ("overdue" is not a code). */
export const slotCodes = (slots: Slot[]): string[] => slots.filter((x): x is string => !!x && x !== "overdue");

const IST_MS = 330 * 60_000;
const minutes = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
/** Why the dialer must not serve a lead now (a sentence for the rep), or null. */
export function dialerBlock(s: DialerSettings, now: Date, usedHour: number, usedDay: number): string | null {
  if (!s.enabled) return "The dialer is switched off. Ask the owner.";
  const t = new Date(now.getTime() + IST_MS);
  const m = t.getUTCHours() * 60 + t.getUTCMinutes();
  if (!s.no_hours_limit && (m < minutes(s.start) || m >= minutes(s.end))) return `Dialer hours are ${s.start} to ${s.end}.`;
  if (s.max_per_hour !== null && usedHour >= s.max_per_hour) return `You've reached ${s.max_per_hour} calls this hour. Try again later.`;
  if (s.max_per_day !== null && usedDay >= s.max_per_day) return `You've reached ${s.max_per_day} calls today.`;
  return null;
}
