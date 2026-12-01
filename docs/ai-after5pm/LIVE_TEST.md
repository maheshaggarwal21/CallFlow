# Live test (team phones only)

Server `.env`: `AI_AFTER5PM_ENABLED=true`, `AI_CALL_ALLOWLIST=<team numbers>`; to test outside the evening, set
`AI_WINDOW_START`/`AI_WINDOW_END` to cover now **and the OmniDim campaign's calling window too** (OmniDim holds calls
outside its own window). Restart the API after each change. Add a test lead with a team number as a new row in the
lead sheet (the way real leads arrive). Watch: Leads tab, the lead's history, Codes → After-5pm AI panel.

| # | Test | Expected |
|---|---|---|
| 1 | New sheet row with a team number | 🤖 circle appears; phone rings within ~1–2 min; greeting uses the first name |
| 2 | Say yes, confirm WhatsApp | Template arrives during the call; she says "share kar diya gaya hai" only after; history: "WhatsApp during call: sent"; status **G** |
| 3 | Break `WATI_TOKEN` on the server, repeat | She says the team will send it; after the call the fallback tries, fails, alert mail; history says "NOT delivered" |
| 4 | Agree, hang up before she sends | Fallback WhatsApp within ~1 min of the call; **G** |
| 5 | "Baad mein pay karunga" | Tool called first; "sent" said only on `sent`; result **D**, follow-up 09:30 next morning |
| 6 | Don't answer (3 times) | Retries at +20 and +60 min; then **A**, follow-up 09:30 next morning |
| 7 | "Kal shaam 6 baje call karna" | **D** at 09:30 next morning for any rep; no AI call the next evening |
| 8 | Same number twice in a day | One call only |
| 9 | 3–4 leads at once | All queued; called one after another |
| 10 | Name "test" or empty | Greeting "नमस्ते जी", no spoken placeholder |
| 11 | Lead outside the window | No AI call; stays New with the reps |
| 12 | Replay a webhook (same call_id) | Processed once |
| 13 | 22:00 | Leftover leads back with the reps; summary mail |

Afterwards put the window back to 17:00–21:30. Clear `AI_CALL_ALLOWLIST` only when the client approves go-live.
