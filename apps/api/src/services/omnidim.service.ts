/**
 * OmniDim (the voice agent that calls new leads; client, 1 Dec 2026). Add a contact to the dynamic campaign, cancel its
 * retries, set its daily hours (from the AI settings), read the account balance. The only agent edit: transfer on/off
 * and its number attached/detached with the AI switch (setAgentLive), never the prompt.
 *   POST {OMNIDIM_API_BASE}/calls/bulk_call/{campaign_id}/add_contact   { to_number, custom_variables, metadata }
 *   GET  {OMNIDIM_API_BASE}/account/balance
 * Mock mode whenever OMNIDIM_API_KEY is unset: nothing goes over the network, the payload is logged.
 */
const base = () => (process.env.OMNIDIM_API_BASE || "https://omnidim.io/api/v1").replace(/\/$/, "");
export const omnidimMock = () => !process.env.OMNIDIM_API_KEY;

async function call(path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(base() + path, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.OMNIDIM_API_KEY}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`OmniDim ${res.status}: ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { throw new Error(`OmniDim sent an unreadable answer: ${text.slice(0, 120)}`); }
}

export type Contact = { to_number: string; custom_variables: Record<string, string>; metadata: Record<string, string> };

/** Queue one lead on the campaign; OmniDim dials it as soon as the line is free (one call at a time). */
export async function addContact(c: Contact): Promise<{ line_id: string }> {
  const campaign = process.env.OMNIDIM_CAMPAIGN_ID;
  if (omnidimMock()) {
    console.log(`[omnidim:mock] add_contact → campaign ${campaign || "(not set)"} ${JSON.stringify(c)}`);
    return { line_id: `mock-${Date.now()}` };
  }
  if (!/^\d+$/.test(campaign ?? "")) throw new Error("OMNIDIM_CAMPAIGN_ID is not set");
  const d = await call(`/calls/bulk_call/${campaign}/add_contact`, { method: "POST", body: JSON.stringify(c) });
  if (d.status !== "success") throw new Error(`OmniDim refused the contact: ${String(d.message ?? d.error ?? "no reason").slice(0, 200)}`);
  return { line_id: String(d.line_id ?? "") };
}

/**
 * Cancel every retry still waiting on the campaign (22:00 close). OmniDim moves a retry that falls after its daily
 * stop to the NEXT evening, by when the reps have the lead.
 */
export async function cancelRetries(): Promise<number> {
  const campaign = process.env.OMNIDIM_CAMPAIGN_ID;
  if (omnidimMock() || !/^\d+$/.test(campaign ?? "")) return 0;
  const d = await call(`/calls/bulk_call/${campaign}/cancel_retries`, { method: "POST", body: "{}" });
  return Number(d.cancelled ?? 0);
}

/** The campaign dials only inside the calling window: it starts at `start` and stops 15 min after `end` (IST). */
export async function setCampaignHours(start: string, end: string): Promise<void> {
  const campaign = process.env.OMNIDIM_CAMPAIGN_ID;
  if (omnidimMock() || !/^\d+$/.test(campaign ?? "")) return;
  const hours = (t: string, plus = 0) => Math.round((Number(t.slice(0, 2)) + (Number(t.slice(3, 5)) + plus) / 60) * 100) / 100;
  await call(`/calls/bulk_call/${campaign}/daily-time-control`, { method: "PUT", body: JSON.stringify({
    enable_daily_hard_stop: true, daily_stop_time: Math.min(23.98, hours(end, 15)), daily_stop_timezone: "Asia/Kolkata",
    enable_daily_auto_start: true, daily_start_time: hours(start), daily_start_timezone: "Asia/Kolkata",
  }) });
}

/**
 * AI calling switched off (client, 12 Dec 2026): customers calling the AI number back still got the agent, and its own
 * transfer list put them through. Off = the number is detached from the agent (no one answers) and transfer is off;
 * on = attached again with transfer on. The transfer numbers are kept: only `enabled` changes.
 */
export async function setAgentLive(on: boolean): Promise<void> {
  const agent = Number(process.env.OMNIDIM_AGENT_ID || 286468), phoneId = Number(process.env.OMNIDIM_PHONE_NUMBER_ID || 8777);
  if (omnidimMock()) return console.log(`[omnidim:mock] agent ${agent} live=${on}`);
  const a = await call(`/agents/${agent}`);
  const options = a.transfer_options ?? a.agent?.transfer_options;
  if (!Array.isArray(options) || !options.length) throw new Error("the agent's transfer numbers could not be read");
  if (!!(a.is_transfer_enabled ?? a.agent?.is_transfer_enabled) !== on)
    await call(`/agents/${agent}`, { method: "PUT", body: JSON.stringify({ transfer: { enabled: on, transfer_options: options } }) });
  await call(`/phone_number/${on ? "attach" : "detach"}`, { method: "POST", body: JSON.stringify(on ? { phone_number_id: phoneId, agent_id: agent } : { phone_number_id: phoneId }) });
}

export type Balance ={ usd: number; minutes: number; rate: number; auto_recharge: boolean; usage_based: boolean };
export async function getBalance(): Promise<Balance | null> {
  if (omnidimMock()) return null;
  const d = await call("/account/balance");
  return {
    usd: Number(d.balance?.amount ?? 0), minutes: Number(d.estimated_minutes_remaining ?? 0), rate: Number(d.rates_per_minute_usd ?? 0),
    auto_recharge: !!d.auto_recharge?.enabled, usage_based: !!d.plan?.is_usage_based,
  };
}
