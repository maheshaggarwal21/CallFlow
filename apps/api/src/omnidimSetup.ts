/**
 * One-time OmniDim setup for the after-5pm AI calls (client, 1 Dec 2026; docs/ai-after5pm/OMNIDIM_SETUP.md).
 * Only ADDS things around the agent; it never edits the agent's prompt or settings (no PUT /agents/{id}).
 *   1. attach phone number 8777 to agent 286468 for outbound (bulk) calls
 *   2. create the Custom API tool send_trial_booking_whatsapp, attach it to the agent
 *   3. add a post-call webhook action (the existing email action is left as it is)
 *   4. create the dynamic campaign, with its 17:00–21:45 IST calling window
 * Dry run by default: prints every request and sends only the read-only checks. --apply sends them.
 *   OMNIDIM_API_KEY=… OMNIDIM_TOOL_SECRET=… OMNIDIM_WEBHOOK_SECRET=… PUBLIC_API=https://callflow.maxmusicschool.co.in \
 *     node dist/omnidimSetup.js [--apply]
 */
import "dotenv/config";

const API = (process.env.OMNIDIM_API_BASE || "https://omnidim.io/api/v1").replace(/\/$/, "");
const KEY = process.env.OMNIDIM_API_KEY ?? "";
const AGENT = Number(process.env.OMNIDIM_AGENT_ID || 286468);
const PHONE_ID = Number(process.env.OMNIDIM_PHONE_NUMBER_ID || 8777);
const AGENT_NAME = "Max Music School Guitar Trial Sales Assistant";
const SITE = (process.env.PUBLIC_API || "https://callflow.maxmusicschool.co.in").replace(/\/$/, "");
const apply = process.argv.includes("--apply");
const mask = (s: string) => s.replace(process.env.OMNIDIM_TOOL_SECRET || "\u0000", "<tool secret>").replace(process.env.OMNIDIM_WEBHOOK_SECRET || "\u0000", "<webhook secret>");

async function req(method: string, path: string, body?: unknown, readOnly = false): Promise<any> {
  // never anything that changes the agent itself (client rule): only these paths are allowed to write
  if (!readOnly && !/^\/(phone_number\/attach|integrations\/custom-api|agents\/\d+\/(integrations|post-call-actions)|calls\/bulk_call\/(create|\d+\/daily-time-control))$/.test(path)) {
    throw new Error(`refusing ${method} ${path}: not one of the setup's additions`);
  }
  console.log(`\n${apply || readOnly ? "→" : "[dry run]"} ${method} ${path}${body ? `\n${mask(JSON.stringify(body, null, 2))}` : ""}`);
  if (!apply && !readOnly) return null;
  const res = await fetch(API + path, {
    method, headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000), redirect: "error",
  });
  const text = await res.text();
  console.log(`  ${res.status} ${text.slice(0, 300)}`);
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`);
  return JSON.parse(text);
}

async function main() {
  if (!KEY) throw new Error("OMNIDIM_API_KEY is not set");
  for (const k of ["OMNIDIM_TOOL_SECRET", "OMNIDIM_WEBHOOK_SECRET"]) if ((process.env[k] ?? "").length < 32) throw new Error(`${k} must be 32+ characters (the same value as on the server)`);
  const agent = await req("GET", `/agents/${AGENT}`, undefined, true);
  if (agent?.name !== AGENT_NAME) throw new Error(`agent ${AGENT} is "${agent?.name}", not "${AGENT_NAME}": stopping`);
  const phones = await req("GET", "/phone_number/list?pageno=1&pagesize=50", undefined, true);
  const phone = phones?.phone_numbers?.find((p: any) => p.id === PHONE_ID);
  if (!phone) throw new Error(`phone number ${PHONE_ID} not found`);

  // 1. the number runs this agent's bulk calls
  if (phone.active_bot_id !== AGENT) await req("POST", "/phone_number/attach", { phone_number_id: PHONE_ID, agent_id: AGENT });
  else console.log(`\n✓ number ${phone.phone_number} already on agent ${AGENT}`);

  // 2. the WhatsApp tool (its description matches the prompt's payment step, docs/ai-after5pm/PROMPT_CHANGE.md);
  // skipped when the agent already has it, so a re-run after a stop adds nothing twice
  const hasTool = JSON.stringify(agent?.integrations ?? []).includes("send_trial_booking_whatsapp");
  if (hasTool) console.log(`\n✓ agent ${AGENT} already has send_trial_booking_whatsapp`);
  const tool = hasTool ? null : await req("POST", "/integrations/custom-api", {
    name: "send_trial_booking_whatsapp",
    url: `${SITE}/api/v1/ai/tools/send-trial-whatsapp`,
    method: "POST",
    description: "Sends the ₹299 guitar trial payment link to the customer on WhatsApp. Call this tool as soon as the customer agrees to join or register for the trial, or asks for the payment link, and after confirming their WhatsApp number. Always call it BEFORE telling the customer that the payment link has been shared. If the response status is \"sent\", tell the customer the link has been sent on WhatsApp. If the status is \"failed\", tell the customer the team will send the link on WhatsApp in a few minutes. Call it at most once per call.",
    headers: [{ key: "x-tool-secret", value: process.env.OMNIDIM_TOOL_SECRET }],
    body_params: [
      { key: "whatsapp_number", type: "string", required: false, isLLMGenerated: true,
        description: "The customer's 10-digit WhatsApp number, only if they gave or confirmed a different number. Leave empty if they said the number we are calling is on WhatsApp." },
      { key: "customer_name", type: "string", required: false, isLLMGenerated: true, description: "Customer's first name as said in the call." },
    ],
    request_timeout: 8,
  });
  const toolId = tool?.id ?? tool?.integration?.id ?? 0; // 0 in a dry run
  if (!hasTool) await req("POST", `/agents/${AGENT}/integrations`, { integration_id: toolId });

  // 3. post-call webhook: every status, no keys defined (it receives every key the email action extracts)
  // (OmniDim renamed the path to post-call-actions by 5 Dec 2026; skipped when our webhook is already there)
  const actions = await req("GET", `/agents/${AGENT}/post-call-actions`, undefined, true);
  const hookUrl = `${SITE}/api/v1/ai/webhooks/omnidim?token=${process.env.OMNIDIM_WEBHOOK_SECRET}`;
  if (actions?.actions?.some((a: any) => a.url === hookUrl)) console.log("\n✓ webhook already on the agent");
  else await req("POST", `/agents/${AGENT}/post-call-actions`, {
    type: "webhook",
    url: hookUrl,
    // the agent had no other post-call action by 5 Dec 2026, so the webhook asks for the keys lib/ai/rules.ts reads
    extracted_variables: [
      { key: "lead_interest", prompt: "One short English sentence on the customer's interest in the ₹299 guitar trial. Start with \"Interested\" if they agreed to join or asked for the payment link; \"Not interested\" if they refused; \"Wants a call later\" if they asked to be called back or need time to think or ask family. Add the reason they gave." },
      { key: "follow_up_time", prompt: "If the customer asked to be called back, the day and time they said (e.g. \"tomorrow 6 pm\"). Otherwise NA." },
      { key: "confirmed_whatsapp_number", prompt: "The 10-digit WhatsApp number the customer gave or confirmed, only if it differs from the number called. Otherwise NA." },
      { key: "callback_phone_number", prompt: "Another phone number the customer asked to be called on, 10 digits. Otherwise NA." },
    ],
    include: ["summary", "extracted_variables", "sentiment", "fullConversation"],
    trigger_call_statuses: ["completed", "voicemail_detected", "no-answer", "busy", "failed", "canceled"],
  });

  // 4. the dynamic campaign: one call at a time, 2 retries (+20, +60 min), IST window
  const camp = await req("POST", "/calls/bulk_call/create", {
    name: "After-5pm leads (AI)", phone_number_id: PHONE_ID, bot_id: AGENT, is_dynamic: true, timezone: "Asia/Kolkata",
    concurrent_call_limit: 1, enabled_reschedule_call: false, skip_known_invalid_numbers: true,
    retry_config: { auto_retry: true, retry_steps: [{ delay: 20, unit: "minutes" }, { delay: 60, unit: "minutes" }],
      retry_unanswered: "no_reply_or_short", retry_unanswered_max_seconds: 10 },
  });
  const campId = camp?.id ?? 0; // 0 in a dry run
  await req("PUT", `/calls/bulk_call/${campId}/daily-time-control`, {
    enable_daily_hard_stop: true, daily_stop_time: 21.75, daily_stop_timezone: "Asia/Kolkata",
    enable_daily_auto_start: true, daily_start_time: 17, daily_start_timezone: "Asia/Kolkata",
  });
  console.log(`\n${apply ? "Done." : "Dry run: nothing was changed. Add --apply to send these."} Put OMNIDIM_CAMPAIGN_ID=${campId} in the server's .env.`);
}

main().catch((e) => { console.error(`\nStopped: ${(e as Error).message}`); process.exitCode = 1; });
