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

