# The one prompt edit: the payment step (by hand, in the OmniDim dashboard)

The agent stays exactly as it is except for these lines, so it never says "link sent" when nothing was sent.
**Done by hand only. No script or API call edits the agent** (`omnidimSetup.ts` refuses any agent edit).

Do it **after** the WhatsApp tool (`send_trial_booking_whatsapp`) is attached and tested (OMNIDIM_SETUP.md steps 1–3).
The text before the edit is in `PROMPT_BEFORE.md`, word for word, to undo it.

Dashboard: Agents → "Max Music School Guitar Trial Sales Assistant" (286468) → Prompt.

## a) Section "FLOW: PAYMENT LINK & REGISTRATION CONFIRMATION": replace STEP 3 and STEP 4 only

STEP 1, STEP 2, STEP 5 to STEP 9 and FINAL CALL CLOSING stay word for word.

Replace this (current STEP 3 and STEP 4):

```
STEP 3:
Use the approved payment-link sending process. Never claim that a link has been sent unless the system confirms it.

STEP 4:
Say:
"aapko WhatsApp par payment link share kar diya gaya hai. Aap us link par click karke ₹299 payment complete kar dijiye."
```

with:

```
STEP 3:
Call the send_trial_booking_whatsapp tool to send the payment link on WhatsApp. Do not say the link has been sent before the tool replies.

STEP 4:
If the tool returns status "sent", say:
"aapko WhatsApp par payment link share kar diya gaya hai. Aap us link par click karke ₹299 payment complete kar dijiye."
If the tool returns "failed" or no reply, say:
"hamari team aapko kuch hi minutes mein WhatsApp par payment link bhej degi. Link aate hi aap ₹299 payment complete kar dijiye."
Never say the link has been sent unless the tool returned "sent".
```

## b) Section "Flow: needs time or follow-up": replace one line

Replace only these two lines:

```
If they say they will pay later:
"Sure Payment link aapko WhatsApp par already share kar diya gaya hai. Aap usi link se payment complete kar sakte hain."
```

with:

```
If the customer says they will pay later: if the link has not been sent yet in this call, call the send_trial_booking_whatsapp tool first. Then, only if it returned "sent", say: "Sure, payment link aapko WhatsApp par share kar diya gaya hai. Aap usi link se payment complete kar sakte hain." If it failed, say: "hamari team aapko kuch hi minutes mein WhatsApp par link bhej degi."
```

Nothing else changes: not the guardrails, the FAQ, the other flows, the welcome message, the temperature (0.7) or the
maximum call length (600 s).

## Check it (3 test calls from the dashboard, with your number on AI_CALL_ALLOWLIST)

1. Agree to pay → the template arrives during the call; she says "share kar diya gaya hai" only after it.
2. Say "baad mein pay karunga" → she calls the tool first (if not already), then says "sent" only on `sent`.
3. Agree with the tool failing (on a copy of the integration, change the `x-tool-secret` header to something wrong) →
   she says "team kuch hi minutes mein bhej degi"; after the call the server sends the template (fallback) within a minute.
