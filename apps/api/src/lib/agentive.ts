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


// ── Progressive dialer (client, 22 Dec 2026): the Codes-tab settings and the rule for "may a rep be served a lead now" ──
/** The three kinds of lead the dialer can serve: callbacks due or overdue, new (never called), retries whose wait is over. */
/** "other" = leads a closed or joined code holds (No guitar, Language issue, Not interested, Joined): called only when their code is ticked. */
export type DialOrder = "callback" | "retry" | "new" | "other";
export type DialerSettings = {
  enabled: boolean; auto_advance: boolean; countdown_sec: number;
  start: string; end: string;                 // dialer hours, IST
  max_per_hour: number | null; max_per_day: number | null; // per rep; null = no limit of ours (Agentive's own member_limit still answers if it applies)
  min_gap_min: number;                        // the same number is not served again within this many minutes
  pool: "shared" | "mine";                    // shared = unassigned leads + the rep's own; mine = only the rep's own
  serve_codes: string[] | null;               // the status codes the dialer calls (a new lead counts as Z); null = retry, callback and new leads (closed and joined codes only when ticked)
  order: DialOrder[];                         // which group is served first
};
export const DEFAULT_DIALER: DialerSettings = {
  enabled: false, auto_advance: false, countdown_sec: 10, start: "09:00", end: "21:00", max_per_hour: null, max_per_day: null,
  min_gap_min: 30, pool: "shared", serve_codes: null, order: ["callback", "new", "retry", "other"],
};

const IST_MS = 330 * 60_000;
const minutes = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
/** Why the dialer must not serve a lead now (a sentence for the rep), or null. */
export function dialerBlock(s: DialerSettings, now: Date, usedHour: number, usedDay: number): string | null {
  if (!s.enabled) return "The dialer is switched off. Ask the owner.";
  const t = new Date(now.getTime() + IST_MS);
  const m = t.getUTCHours() * 60 + t.getUTCMinutes();
  if (m < minutes(s.start) || m >= minutes(s.end)) return `Dialer hours are ${s.start} to ${s.end}.`;
  if (s.max_per_hour !== null && usedHour >= s.max_per_hour) return `You've reached ${s.max_per_hour} calls this hour. Try again later.`;
  if (s.max_per_day !== null && usedDay >= s.max_per_day) return `You've reached ${s.max_per_day} calls today.`;
  return null;
}
