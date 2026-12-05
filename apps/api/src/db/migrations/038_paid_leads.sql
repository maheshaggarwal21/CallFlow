-- A school-site payment turns its lead to the paid code once (client, 6 Dec 2026): one row per payment looked at.
CREATE TABLE IF NOT EXISTS payment_leads (
  payment_id VARCHAR(100) PRIMARY KEY,
  lead_id    UUID REFERENCES leads(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- OmniDim call notes link to their saved call, so the lead history plays the R2 copy (seekable)
-- (the calls trigger had attached them to OmniDim's nearest saved status, often the previous try's)
UPDATE lead_interactions i SET call_id = NULL FROM calls c
WHERE i.call_id = c.id AND c.source = 'omnidim' AND i.kind = 'call_outcome';
UPDATE lead_interactions i SET call_id = c.id FROM calls c
WHERE i.kind = 'ai_call' AND i.call_id IS NULL AND c.source_file_key = 'omnidim/' || (i.meta->'omnidim'->>'call_id');

-- OmniDim reports the tool as "call_send_trial_booking_whatsapp": notes saved before the fix said "not called"
UPDATE lead_interactions i SET meta = jsonb_set(i.meta, '{omnidim,whatsapp_tool}', '"sent"')
WHERE i.kind = 'ai_call' AND i.meta->'omnidim'->>'whatsapp_tool' = 'not called'
  AND EXISTS (SELECT 1 FROM omnidim_events e, jsonb_array_elements(e.payload->'call_report'->'tool_calls') t
              WHERE e.call_id = (i.meta->'omnidim'->>'call_id')::bigint
                AND t->>'name' = 'call_send_trial_booking_whatsapp' AND t->'output'->'response'->>'status' = 'sent');
