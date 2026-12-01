-- MIGRATION 036 — after-5pm AI calling (client, 1 Dec 2026; docs/ai-after5pm/). New leads that arrive 17:00–21:30 IST
-- are called by the OmniDim voice agent; WATI sends the ₹299 booking template. Re-runnable.

-- What the AI did with a lead. These are apart from the reps' codes; the AI's result codes (G / D / A) go through the
-- normal outcome columns, saved as by the OmniDim user below.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_status        VARCHAR(20);   -- queued | interested | follow_up | not_interested | unclear | unreachable | skipped
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_skip_reason   VARCHAR(30);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_queued_at     TIMESTAMPTZ;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_line_id       TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_call_id       BIGINT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_attempts      INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_summary       TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_recording_url TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_extracted     JSONB;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_last_event_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_leads_ai_status ON leads (ai_status, ai_queued_at) WHERE ai_status IS NOT NULL;

-- Every OmniDim post-call webhook, once per call_id (OmniDim retries, so the same call can arrive twice)
CREATE TABLE IF NOT EXISTS omnidim_events (
  call_id     BIGINT PRIMARY KEY,
  lead_id     UUID REFERENCES leads(id) ON DELETE SET NULL,
  event       TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payload     JSONB NOT NULL
);

-- Every WhatsApp this module sends (or tries to): the 24 h "never twice" check and the evening numbers
CREATE TABLE IF NOT EXISTS wa_sends (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id       UUID REFERENCES leads(id) ON DELETE SET NULL,
  phone10       VARCHAR(10) NOT NULL,
  template      TEXT NOT NULL,
  trigger       VARCHAR(30) NOT NULL,             -- ai_tool | ai_webhook_fallback
  status        VARCHAR(10) NOT NULL,             -- sent | failed | mock
  wati_response JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wa_sends_phone ON wa_sends (phone10, template, created_at);

-- Lead history: the AI's calls and WhatsApp sends
ALTER TABLE lead_interactions DROP CONSTRAINT IF EXISTS lead_interactions_kind_check;
ALTER TABLE lead_interactions ADD CONSTRAINT lead_interactions_kind_check
  CHECK (kind IN ('call_outcome','system','reenquiry','ai_call','whatsapp'));

-- OmniDim as a user (client, 1 Dec 2026): its own CallFlow ID for the school site's payments, its face on Leads, its
-- name on the leads it handles. A system user can't log in and is left out of salary and the reps' lists.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT false;
-- Reg No 0: given here so it never takes a number from the reps' Reg No counter
INSERT INTO employees (name, email, role, status, password_hash, color, is_system, employee_code)
SELECT 'OmniDim', 'omnidim@callflow.system', 'employee', 'active', '!no-login', '#7c3aed', true, 0
WHERE NOT EXISTS (SELECT 1 FROM employees WHERE email = 'omnidim@callflow.system');
