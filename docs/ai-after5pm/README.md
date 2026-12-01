# After-5pm AI calls (OmniDim + WATI)

Agreed with the client on 1 Dec 2026. New leads that arrive in the Leads tab between **17:00 and 21:30 IST** are called
within about a minute by the OmniDim voice agent (286468). Our server makes every decision; OmniDim only places calls
and WATI only sends the WhatsApp.

## The flow

1. **A lead arrives** (Google Sheet → `/crm/leads/ingest`, about a minute). For each NEW lead (never a re-enquiry) the
   intake calls `maybeQueueAiCall` without waiting. It checks, in order, and saves the reason when it stops:
   switched on (`AI_AFTER5PM_ENABLED`; off = the lead isn't touched) → Indian mobile (6–9…) → on the test list when
   one is set → inside the window → this number not sent to OmniDim in 24 h → **no rep on it** (not assigned, not open,
   no status saved). Then the lead is locked to the **OmniDim** user and added to the dynamic campaign with
   `customer_name` (first name, cleaned; "" for junk) and the lead id in `metadata`.
2. **On Leads** everyone sees OmniDim's 🤖 circle (click: go to the lead it's calling) and "🤖 OmniDim handling" on
   its leads. Reps can't save on a lead OmniDim holds.
3. **During the call**, when the customer agrees, the agent calls `POST /api/v1/ai/tools/send-trial-whatsapp`
   (header `x-tool-secret`). The server sends `12_days_299_booking_details` (₹299 Razorpay link inside) via WATI,
   never twice to a number in 24 h, and answers `{status:"sent"}` or `{status:"failed",reason}` within ~4 s. The
   agent says "link sent" only on `sent` (the manual prompt edit, `PROMPT_CHANGE.md`).
4. **After the call**, OmniDim posts to `POST /api/v1/ai/webhooks/omnidim?token=…`. Stored once per call_id
   (`omnidim_events`); a history entry with summary, recording and what the tool did. Then, as the OmniDim user:

   | Result | Lead status | Also |
   |---|---|---|
   | Interested | **G · Interested** | WhatsApp sent after the call if it wasn't during it; if that fails too: alert + "NOT delivered, send by hand" |
   | Call me later | **D · Talk to later**, follow-up **09:30 next morning** (Sunday skipped) | for any rep |
   | No answer, retries used up | **A · Not picked**, follow-up 09:30 next morning | |
   | Not interested | unchanged | a note with what was said |
   | Unclear / very short | unchanged (New) | a note |

   OmniDim retrying → nothing yet. The AI never sets any other code, and nothing changes when a payment arrives.
5. **22:00 IST close**: OmniDim's waiting retries are cancelled (it would otherwise call them the next evening); leads it
   still holds go to the reps (tried → A at 09:30; never reached → New). Then the summary mail to `AI_ALERT_TO`.
   **16:30 IST**: balance check (mail when below `OMNIDIM_MIN_BALANCE_USD` or auto-recharge is off).
6. **Payments**: OmniDim is a user (Users tab, Reg No 0, no login, no salary) with its own CallFlow ID, so the school
   site can file payments under it. Any payment from a number OmniDim sent the link to also shows "🤖 Handled by OmniDim".

## Code

- `apps/api/src/lib/ai/rules.ts` (+ `lib/aiRules.test.ts`): window, next morning, name, number, call result.
- `apps/api/src/services/aiCalls.service.ts`: queue, WhatsApp, webhook, presence, jobs. `omnidim.service.ts`: add
  contact, balance, cancel retries (mock without `OMNIDIM_API_KEY`).
- `apps/api/src/routes/ai.routes.ts`: the tool, the webhook, read-only settings/summary for the Codes tab.
- Migration `036_ai_after5pm.sql`; the Z fix in `crm.service.ts` and `src/fixZLeads.ts`.
- Web: Leads (circle, tag, AI chip), lead history (AI entries), Payments (OmniDim mark), Codes (AI panel).

## Run it locally (mock: nothing is called or sent)

```
cd apps/api && npm run build && node -r ./dist/crmDevEnv.js dist/migrate.js   # local DB only (crmDevEnv refuses others)
node --test dist/lib/*.test.js                                                 # unit tests (also with TZ=America/Los_Angeles)
npm run ai:simulate                                                            # 26 end-to-end checks on its own API, port 4010
```

`crmDevEnv` blanks `OMNIDIM_API_KEY` and sets `WATI_DRY_RUN=1`, so a local run never calls OmniDim or sends a WhatsApp.

## Going live, in order

1. Deploy with the switch **off** (migration 036 runs; nothing calls anyone).
2. Z fix: `node dist/fixZLeads.js` (dry run, shows the count) → `--apply` once agreed.
3. Server `.env`: `OMNIDIM_API_KEY`, `OMNIDIM_TOOL_SECRET` and `OMNIDIM_WEBHOOK_SECRET` (`openssl rand -hex 24` each),
   `AI_ALERT_TO`, `AI_CALL_ALLOWLIST=<team numbers>`; restart the API.
4. OmniDim setup (`OMNIDIM_SETUP.md`: script dry run → `--apply`), then `OMNIDIM_CAMPAIGN_ID` in `.env`, restart.
5. The prompt edit (`PROMPT_CHANGE.md`) and its 3 test calls.
6. Live test (`LIVE_TEST.md`) with `AI_AFTER5PM_ENABLED=true` and the test list.
7. Go-live when the client approves: clear `AI_CALL_ALLOWLIST`, restart.
