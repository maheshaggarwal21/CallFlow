# OmniDim setup (once)

Everything here is an ADDITION around agent 286468. The agent's prompt and settings are never changed by code; the one
prompt edit is manual, in `PROMPT_CHANGE.md`.

Account facts (read 1 Dec 2026): agent 286468 "Max Music School Guitar Trial Sales Assistant", outgoing, Hinglish,
gpt-4.1-mini, temperature 0.7, 600 s max; number +91 94294 91612 = phone_number_id 8777, still attached to the DELETED
agent 286055; concurrency 1; balance $23.14 (≈367 min at $0.063/min); **auto-recharge OFF**. The account's time zone
is America/Los_Angeles, so every time below says Asia/Kolkata explicitly.

## The quick way: the script

On the server (or the laptop), with the same two secrets the server uses:

```
cd /root/CallFlow/apps/api
OMNIDIM_API_KEY=… OMNIDIM_TOOL_SECRET=… OMNIDIM_WEBHOOK_SECRET=… node dist/omnidimSetup.js          # dry run: prints every request
OMNIDIM_API_KEY=… OMNIDIM_TOOL_SECRET=… OMNIDIM_WEBHOOK_SECRET=… node dist/omnidimSetup.js --apply  # sends them
```

It stops unless agent 286468 is named "Max Music School Guitar Trial Sales Assistant", and it can only call the four
setup endpoints below. It prints the new campaign id: put it in the server's `.env` as `OMNIDIM_CAMPAIGN_ID`.

## The same by hand (dashboard)

1. **Phone number** → +91 94294 91612 → attach agent 286468 (outbound). Check the list shows it on 286468.
2. **Integrations → Custom API → New**
   - Name `send_trial_booking_whatsapp`, POST `https://callflow.maxmusicschool.co.in/api/v1/ai/tools/send-trial-whatsapp`
   - Header `x-tool-secret: <OMNIDIM_TOOL_SECRET>`; request timeout 8 s; **Pass call metadata: ON**
   - Body params (AI Generated ON, both optional):
     - `whatsapp_number`: "The customer's 10-digit WhatsApp number, only if they gave or confirmed a different number.
       Leave empty if they said the number we are calling is on WhatsApp."
     - `customer_name`: "Customer's first name as said in the call."
   - Description: "Sends the ₹299 guitar trial payment link to the customer on WhatsApp. Call this tool as soon as the
     customer agrees to join or register for the trial, or asks for the payment link, and after confirming their WhatsApp
     number. Always call it BEFORE telling the customer that the payment link has been shared. If the response status is
     "sent", tell the customer the link has been sent on WhatsApp. If the status is "failed", tell the customer the team
     will send the link on WhatsApp in a few minutes. Call it at most once per call."
   - Attach it to agent 286468. Test tab: with a number on `AI_CALL_ALLOWLIST`, expect `{"status":"sent"}`.
3. **Agent → Post-call actions → Add → Webhook** (leave the email action as it is)
   - URL `https://callflow.maxmusicschool.co.in/api/v1/ai/webhooks/omnidim?token=<OMNIDIM_WEBHOOK_SECRET>`
   - Include: summary, extracted variables, sentiment, full conversation
   - Statuses: completed, voicemail_detected, no-answer, busy, failed, canceled
   - Extracted variables: **define none** (it then receives the email action's keys: lead_interest, follow_up_time,
     callback_phone_number, lead_question, payment_status). Never redefine one of those with another prompt (400).
4. **Bulk call → New → Dynamic campaign**: "After-5pm leads (AI)", number 8777, agent 286468, time zone Asia/Kolkata,
   1 call at a time, auto retry +20 min and +60 min (retry no reply / under 10 s), reschedule OFF, skip known invalid
   numbers ON, daily auto start 17:00, daily hard stop 21:45. Put its id in `OMNIDIM_CAMPAIGN_ID`.
5. **The prompt edit**: `PROMPT_CHANGE.md`, then its 3 test calls.
6. **Billing**: top up ($100 gives the lower per-minute rate) and turn auto-recharge ON. The number renews monthly
   from the balance. CallFlow checks the balance at 16:30 IST and mails `AI_ALERT_TO` if it is low or auto-recharge is off.
