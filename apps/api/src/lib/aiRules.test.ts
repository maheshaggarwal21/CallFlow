import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyAiOutcome, cleanName, inWindow, isMobile, nextMorning, pickTarget, spokenSlot, spokenWhen, toolResult, wantsHuman } from "./ai/rules";

// IST = UTC + 5:30; these hold whatever TZ the process runs in (run with TZ=UTC and TZ=America/Los_Angeles)
const ist = (hhmm: string, day = "2026-12-01") => new Date(`${day}T${hhmm}:00+05:30`);

test("calling window 17:00–21:30 IST", () => {
  const w = (t: string) => inWindow(ist(t), "17:00", "21:30");
  assert.deepEqual(["16:59", "17:00", "20:29", "21:29", "21:30", "23:59", "00:10"].map(w), [false, true, true, true, false, false, false]);
});

test("next morning 09:30 IST, Sunday skipped", () => {
  assert.equal(nextMorning(ist("20:00", "2026-12-01"), "09:30").toISOString(), ist("09:30", "2026-12-02").toISOString()); // Tue → Wed
  assert.equal(nextMorning(ist("23:50", "2026-12-05"), "09:30").toISOString(), ist("09:30", "2026-12-07").toISOString()); // Sat → Mon
  assert.equal(nextMorning(ist("00:30", "2026-12-02"), "09:30").toISOString(), ist("09:30", "2026-12-03").toISOString()); // after midnight: the day after
});

test("cleanName", () => {
  const cases: [string, string][] = [["rahul kumar", "Rahul"], ["RAHUL", "Rahul"], ["राहुल शर्मा", "राहुल"], ["test", ""], [".", ""], ["", ""],
    ["123", ""], ["Dr. Amit", "Amit"], ["a", ""], ["  priya_sharma ", "Priya"], ["Test User", ""]];
  for (const [raw, want] of cases) assert.equal(cleanName(raw), want, raw);
  assert.equal(cleanName(undefined), "");
});

test("mobile numbers and the WhatsApp target", () => {
  assert.equal(isMobile("9876543210"), true);
  assert.equal(isMobile("5876543210"), false);
  const did = "+919429491612";
  // a number the customer gave wins; spoken with spaces or +91 is fine
  assert.equal(pickTarget({ whatsapp_number: "+91 98765 43210", from_number: did, to_number: "+919000012345" }, did), "9876543210");
  // empty / junk → the number we called, with our number on either side
  assert.equal(pickTarget({ whatsapp_number: "", from_number: did, to_number: "+919000012345" }, did), "9000012345");
  assert.equal(pickTarget({ whatsapp_number: "na", from_number: "+919000012345", to_number: did }, did), "9000012345");
  assert.equal(pickTarget({ whatsapp_number: "12", from_number: did, to_number: did }, did), null);
});

const done = (lead_interest: string, extra: Record<string, unknown> = {}) =>
  classifyAiOutcome({ call_status: "completed", retry: { will_retry: false, status: "none" }, call_report: { extracted_variables: { lead_interest, ...extra } } });

test("call results: sentences from the agent", () => {
  assert.equal(done("Not interested in the available online paid guitar trial; interested only in offline classes."), "not_interested");
  assert.equal(done("Interested"), "interested");
  assert.equal(done("Interested in registering for the ₹299 trial."), "interested");
  assert.equal(done("Needs time to discuss with family"), "follow_up");
  assert.equal(done("Interested but will pay later"), "follow_up");
  assert.equal(done("Unclear", { follow_up_time: "kal shaam 6 baje" }), "follow_up");
  assert.equal(done("Unclear", { follow_up_time: "NA" }), "unclear");
  assert.equal(done(""), "unclear");
  assert.equal(classifyAiOutcome({ call_status: "completed", low_interaction: true, call_report: {} }), "unclear");
});

test("call results: retries", () => {
  assert.equal(classifyAiOutcome({ call_status: "no-answer", retry: { will_retry: true, status: "scheduled" } }), "retrying");
  assert.equal(classifyAiOutcome({ call_status: "busy", retry: { will_retry: false, status: "none" } }), "unreachable");
  assert.equal(classifyAiOutcome({ call_status: "no-answer", retry: { will_retry: "pending", status: "pending" } }), "pending");
  assert.equal(classifyAiOutcome({ call_status: "voicemail_detected" }), "unreachable");
  // answering machine on a "completed" call, and "Not provided" (6 Dec 2026)
  assert.equal(classifyAiOutcome({ call_status: "completed", call_report: { extracted_variables: { lead_interest: "Not provided" },
    full_conversation: "User: The person you're trying to reach is not available. Please record your message." } }), "unreachable");
  assert.equal(done("Not provided"), "unclear");
  // a short "completed" call the campaign will dial again
  assert.equal(classifyAiOutcome({ call_status: "completed", low_interaction: true, retry: { will_retry: true, status: "queued" } }), "retrying");
});

test("what the WhatsApp tool did", () => {
  const tc = (status: string, out: unknown) => ({ call_report: { tool_calls: [{ name: "send_trial_booking_whatsapp", status, output: out }] } });
  assert.equal(toolResult(tc("success", { http_status: 200, response: { status: "sent" } })), "sent");
  assert.equal(toolResult(tc("success", { http_status: 200, response: { status: "failed", reason: "wati_timeout" } })), "failed");
  assert.equal(toolResult(tc("no_result", null)), "failed");
  assert.equal(toolResult({ call_report: { tool_calls: [] } }), "not called");
  assert.equal(toolResult({ call_report: { tool_calls: [{ name: "call_send_trial_booking_whatsapp", status: "success", output: { response: { status: "sent" } } }] } }), "sent");
});

test("follow-up wording: when we spoke and the slot, in IST", () => {
  assert.equal(spokenWhen(ist("12:56", "2026-12-06"), ist("17:20", "2026-12-06")), "आज दोपहर 12-1 बजे के around");
  assert.equal(spokenWhen(ist("17:40", "2026-12-05"), ist("10:00", "2026-12-06")), "कल शाम 5-6 बजे के around");
  assert.equal(spokenWhen(ist("06:38", "2026-12-06"), ist("09:38", "2026-12-06")), "आज सुबह 6-7 बजे के around");
  assert.equal(spokenSlot("9pm–10pm"), "रात 9-10 बजे");
  assert.equal(spokenSlot("6am-7am"), "सुबह 6-7 बजे");
  assert.equal(spokenSlot("12pm–1pm"), "दोपहर 12-1 बजे");
  assert.equal(spokenSlot("9:00 pm - 10:00 pm"), "रात 9-10 बजे"); // the form's own format
  assert.equal(spokenSlot("10:00 am – 11:00 am"), "सुबह 10-11 बजे");
  assert.equal(spokenSlot(null), "आपके चुने हुए time");
});

test("a customer who asked for a person", () => {
  const said = (llm: string, user = "") => wantsHuman({ call_report: { full_conversation: `User: ${user}\nLLM: ${llm}` } });
  assert.equal(said("जी बिल्कुल, मैं आपको अभी हमारी team से connect करती हूँ, कृपया line पर बने रहिए।"), true);
  assert.equal(said("हमारे senior counsellor आपको सुबह 9:30 बजे के बाद ख़ुद call करेंगे।"), true);
  assert.equal(said("ये classes Zoom पर होती हैं।", "मुझे team से connect करो"), false); // only the agent's own line counts
  assert.equal(said("जी, मैंने आपकी request हमारी team को forward कर दी है, वो आपको जल्दी call करके confirm करेंगे।"), true);
  assert.equal(said("Sure, I have forwarded your request to our team, they will call you back to confirm."), true);
  assert.equal(said("Of course, I am connecting you to our team now, please stay on the line."), true);
  assert.equal(said("इसके बारे में आपको हमारी management team बताएगी। मैं आपकी call उन्हें forward कर रही हूँ, आप please line पर बने रहिए।"), true);
  assert.equal(said("Our management team will tell you about that. I am forwarding your call to our management team, please stay on the line."), true);
  assert.equal(said("full course की fee के लिए हमारी management team आपको detail में बताएगी।"), true); // Arati, 6 Dec: mentioned, did not transfer
  assert.equal(wantsHuman({ hangup_reason: "Call transferred" }), true);
  assert.equal(wantsHuman({}), false);
});
