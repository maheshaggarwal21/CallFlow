// After-5pm AI calls, end to end on the LOCAL database with OmniDim and WATI in mock mode (client, 1 Dec 2026).
//   npm run ai:simulate
// Starts its own API on port 4010 (AI switched on, window all day, test secrets), then: a lead arrives → queued for
// OmniDim → the agent's WhatsApp tool → a post-call webhook for every outcome → the 22:00 close. Prints each lead's
// state, history and WhatsApp log, checks the expected result, and deletes its test leads at the end.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const api = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pool = require(path.join(api, "dist/db/pool")).default; // crmDevEnv (preloaded) refused anything but a local DB
const ai = require(path.join(api, "dist/services/aiCalls.service"));

const PORT = 4010, B = `http://127.0.0.1:${PORT}/api/v1`;
const TOOL = randomBytes(24).toString("hex"), HOOK = randomBytes(24).toString("hex");
const env = {
  ...process.env, AI_SIM_PORT: String(PORT), AI_AFTER5PM_ENABLED: "true", AI_WINDOW_START: "00:00", AI_WINDOW_END: "23:59",
  OMNIDIM_TOOL_SECRET: TOOL, OMNIDIM_WEBHOOK_SECRET: HOOK, OMNIDIM_API_KEY: "", AI_CALL_ALLOWLIST: "",
};
Object.assign(process.env, env); // the services used directly below read the same settings
const child = spawn(process.execPath, ["-r", "./dist/crmDevEnv.js", "-r", "./scripts/aiSimEnv.cjs", "dist/index.js"], { cwd: api, env, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
child.stdout.on("data", (d) => { log += d; }); child.stderr.on("data", (d) => { log += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60 && !log.includes(`listening on port ${PORT}`); i++) await sleep(250);

let pass = 0, fail = 0;
const ok = (c, what, extra = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${what}${!c && extra ? `  ${extra}` : ""}`); };
const post = async (p, body, headers = {}) => {
  const r = await fetch(B + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const stamp = Date.now().toString().slice(-5);
const num = (i) => `9000${stamp}${i}`.slice(0, 10); // fake 90000-style numbers only
const DID = "+919429491612";
const ingest = (rows) => post("/crm/leads/ingest", rows, { "X-CRM-Secret": process.env.CRM_INGEST_SECRET });
const lead = async (p10) => (await pool.query(
  `SELECT l.id, l.lead_code, l.status, l.current_code, l.next_followup_at, l.ai_status, l.ai_skip_reason, l.ai_attempts, e.name AS locked_by
   FROM leads l LEFT JOIN employees e ON e.id = l.locked_by AND l.locked_until > NOW() WHERE l.phone10 = $1`, [p10])).rows[0];
const waitFor = async (p10, fn) => { for (let i = 0; i < 40; i++) { const l = await lead(p10); if (l && fn(l)) return l; await sleep(150); } return lead(p10); };
const hook = (body, token = HOOK) => post(`/ai/webhooks/omnidim?token=${token}`, body);
let callId = Number(stamp) * 100;
const webhook = (l, p10, status, extra = {}) => ({
  call_id: ++callId, bot_id: 286468, call_status: status, from_number: DID, to_number: `+91${p10}`, call_duration: status === "completed" ? 184 : 0,
  recording_url: status === "completed" ? "https://backend.omnidim.io/rec/fake.wav" : false, low_interaction: false,
  metadata: { lead_id: l.id, lead_code: l.lead_code }, retry: { attempt: 1, max_attempts: 3, will_retry: false, status: "none" },
  call_report: { summary: "Fake call for the simulation.", extracted_variables: {}, tool_calls: [], interactions: [] }, ...extra,
});
const settle = async (p10, fn) => waitFor(p10, fn);

try {
  // ── 1. a lead arrives ──
  const n = Array.from({ length: 9 }, (_, i) => num(i));
  const r = await ingest(n.map((p, i) => ({ external_id: `ai-sim-${stamp}-${i}`, name: i === 0 ? "rahul kumar" : i === 1 ? "test" : `Sim Lead ${i}`, phone: p, source: "Meta", campaign: "AI simulate" })));
  ok(r.status === 200 && r.data.results.every((x) => x.result === "created"), "intake: 9 new leads created", JSON.stringify(r.data));
  const l0 = await waitFor(n[0], (l) => l.ai_status === "queued");
  ok(l0.ai_status === "queued" && l0.locked_by === "OmniDim", "a new lead is queued for OmniDim and locked to it", JSON.stringify(l0));
  ok(/\[omnidim:mock\] add_contact/.test(log) && log.includes('"customer_name":"Rahul"') && log.includes(`"lead_id":"${l0.id}"`),
    "mock add_contact: +91 number, customer_name Rahul, lead id in metadata");
  ok(log.includes('"customer_name":""'), 'name "test" → customer_name "" (greeting "नमस्ते जी")');
  console.log("\n  payload:", log.match(/\[omnidim:mock\] add_contact[^\n]*/)?.[0], "\n");

  // a lead a rep has already: never sent to OmniDim
  const repLead = num(9);
  const rep = (await pool.query("SELECT id FROM employees WHERE role = 'employee' AND NOT is_system AND status = 'active' LIMIT 1")).rows[0];
  await ingest([{ external_id: `ai-sim-${stamp}-rep`, name: "Rep Lead", phone: repLead, source: "Meta", rep: "" }]);
  const lr = await waitFor(repLead, (l) => !!l.ai_status);
  ok(lr.ai_status === "queued", "(a lead without a rep is queued)");
  await pool.query("UPDATE leads SET ai_status = NULL, assigned_to = $2, locked_by = NULL WHERE phone10 = $1", [repLead, rep.id]);
  const lrId = (await lead(repLead)).id;
  ok((await ai.maybeQueueAiCall(lrId)) === "rep_handling" && (await lead(repLead)).ai_skip_reason === "rep_handling", "a lead assigned to a rep is never sent to OmniDim");

  // ── 2. the agent's WhatsApp tool, during the call ──
  ok((await post("/ai/tools/send-trial-whatsapp", { whatsapp_number: "" }, { "x-tool-secret": "wrong" })).status === 401, "tool: wrong secret → 401");
  const t1 = await post("/ai/tools/send-trial-whatsapp", { whatsapp_number: "", customer_name: "Rahul", from_number: DID, to_number: `+91${n[0]}` }, { "x-tool-secret": TOOL });
  ok(t1.data?.status === "sent", "tool: sends the booking template to the number we called", JSON.stringify(t1.data));
  const t2 = await post("/ai/tools/send-trial-whatsapp", { whatsapp_number: "", from_number: DID, to_number: `+91${n[0]}` }, { "x-tool-secret": TOOL });
  const rows0 = (await pool.query("SELECT count(*)::int AS n FROM wa_sends WHERE phone10 = $1", [n[0]])).rows[0].n;
  ok(t2.data?.status === "sent" && rows0 === 1, "tool: asked again → \"sent\", not sent twice", `rows ${rows0}`);
  const t3 = await post("/ai/tools/send-trial-whatsapp", { whatsapp_number: "12", from_number: DID, to_number: DID }, { "x-tool-secret": TOOL });
  ok(t3.data?.status === "failed" && t3.data.reason === "invalid_number", "tool: no usable number → failed", JSON.stringify(t3.data));
  ok(log.includes(`[wati:dry-run] → 91${n[0]} template=12_days_299_booking_details`), "WATI test mode: the 12_days_299_booking_details template, nothing really sent");

  // ── 3. after the call: one webhook per outcome ──
  ok((await hook({ call_id: 1 }, "wrong")).status === 401, "webhook: wrong token → 401");
  const L = await Promise.all(n.map(lead));
  const sent = { call_report: { summary: "Agreed to join.", extracted_variables: { lead_interest: "Interested" },
    tool_calls: [{ name: "send_trial_booking_whatsapp", status: "success", output: { http_status: 200, response: { status: "sent" } } }] } };
  const cases = [
    [0, "interested, tool sent", webhook(L[0], n[0], "completed", sent), (l) => l.ai_status === "interested" && l.current_code === "G"],
    [2, "interested, tool never ran → fallback WhatsApp", webhook(L[2], n[2], "completed", { call_report: { summary: "Yes", extracted_variables: { lead_interest: "Interested in the ₹299 trial" }, tool_calls: [] } }),
      (l) => l.ai_status === "interested" && l.current_code === "G"],
    [3, "call me later → D tomorrow 9:30 for any rep", webhook(L[3], n[3], "completed", { call_report: { extracted_variables: { lead_interest: "Needs time", follow_up_time: "kal shaam 6 baje" }, tool_calls: [] } }),
      (l) => l.ai_status === "follow_up" && l.current_code === "D" && !!l.next_followup_at],
    [4, "not interested → note only, status unchanged", webhook(L[4], n[4], "completed", { call_report: { extracted_variables: { lead_interest: "Not interested in the available online paid guitar trial; interested only in offline classes." }, tool_calls: [] } }),
      (l) => l.ai_status === "not_interested" && l.current_code === null && l.status === "new" && !l.locked_by],
    [5, "no answer, OmniDim will retry → still OmniDim's", webhook(L[5], n[5], "no-answer", { retry: { attempt: 1, max_attempts: 3, will_retry: true, status: "scheduled" } }),
      (l) => l.ai_status === "queued" && l.locked_by === "OmniDim"],
    [6, "no answer, tries used up → A tomorrow 9:30", webhook(L[6], n[6], "no-answer", { retry: { attempt: 3, max_attempts: 3, will_retry: false, status: "none" } }),
      (l) => l.ai_status === "unreachable" && l.current_code === "A" && !!l.next_followup_at],
    [7, "unclear (very short call) → back to reps, still New", webhook(L[7], n[7], "completed", { low_interaction: true, call_report: { tool_calls: [] } }),
      (l) => l.ai_status === "unclear" && l.status === "new" && !l.locked_by],
  ];
  for (const [i, what, body, check] of cases) {
    const h = await hook(body);
    const after = await settle(n[i], check);
    ok(h.status === 200 && check(after), `webhook: ${what}`, JSON.stringify(after));
  }
  const fb = (await pool.query("SELECT trigger, status FROM wa_sends WHERE phone10 = $1", [n[2]])).rows;
  ok(fb.length === 1 && fb[0].trigger === "ai_webhook_fallback", "fallback WhatsApp sent once after the call (no send during it)", JSON.stringify(fb));
  ok((await pool.query("SELECT count(*)::int AS n FROM wa_sends WHERE phone10 = $1", [n[0]])).rows[0].n === 1, "no fallback when the tool already sent it");

  // the same call twice; another agent; no metadata (found by phone)
  const dup = webhook(L[4], n[4], "completed", { call_report: { extracted_variables: { lead_interest: "Interested" }, tool_calls: [] } });
  await hook(dup); await sleep(300); await hook(dup); await sleep(300);
  ok((await pool.query("SELECT count(*)::int AS n FROM omnidim_events WHERE call_id = $1", [dup.call_id])).rows[0].n === 1
    && (await lead(n[4])).ai_status === "not_interested", "the same webhook twice: stored once, and a settled lead isn't changed again");
  const other = webhook(L[8], n[8], "completed", { bot_id: 999, call_report: { extracted_variables: { lead_interest: "Interested" }, tool_calls: [] } });
  await hook(other); await sleep(400);
  ok((await lead(n[8])).ai_status === "queued", "a webhook from another agent is stored and ignored");
  const noMeta = webhook(L[8], n[8], "completed", { metadata: null, call_report: { extracted_variables: { lead_interest: "Not interested" }, tool_calls: [] } });
  await hook(noMeta);
  ok((await settle(n[8], (l) => l.ai_status === "not_interested")).ai_status === "not_interested", "no metadata: the lead is found by the number called");

  // ── 4. 22:00 close: what OmniDim still holds goes back to the reps ──
  const closed = await ai.eveningClose();
  const l5 = await lead(n[5]), l1 = await lead(n[1]);
  ok(l5.ai_status === "unreachable" && l5.current_code === "A", "22:00: a lead OmniDim tried but never reached → A, 9:30 tomorrow", JSON.stringify(l5));
  ok(l1.ai_status === "unclear" && l1.ai_skip_reason === "not_reached" && !l1.locked_by && l1.status === "new", "22:00: a lead OmniDim never got to → back to the reps as New", JSON.stringify(l1));
  console.log("\n" + ai.summaryText(closed.summary) + "\n");

  // ── what a rep sees ──
  const hist = (await pool.query(
    `SELECT i.kind, i.code, e.name AS by, left(i.note, 110) AS note FROM lead_interactions i LEFT JOIN employees e ON e.id = i.employee_id
     WHERE i.lead_id = $1 ORDER BY i.created_at`, [L[0].id])).rows;
  console.log(`History of ${L[0].lead_code} (interested):`); console.table(hist);
  console.table((await pool.query("SELECT phone10, trigger, status FROM wa_sends WHERE phone10 LIKE $1 ORDER BY created_at", [`9000${stamp}%`])).rows);
} catch (e) {
  fail++; console.error(e);
} finally {
  const ids = (await pool.query("SELECT id FROM leads WHERE phone10 LIKE $1", [`9000${stamp}%`])).rows.map((r) => r.id);
  await pool.query("DELETE FROM omnidim_events WHERE lead_id = ANY($1)", [ids]);
  await pool.query("DELETE FROM omnidim_events WHERE call_id > $1 AND call_id <= $2", [Number(stamp) * 100, callId]);
  await pool.query("DELETE FROM wa_sends WHERE phone10 LIKE $1", [`9000${stamp}%`]);
  await pool.query("DELETE FROM leads WHERE id = ANY($1)", [ids]);
  child.kill(); await pool.end();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
