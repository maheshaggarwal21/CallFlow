-- MIGRATION 039 — Calls from the CRM through Agentive click-to-call (client, 22 Dec 2026).
-- A rep presses Call on a lead; Agentive rings the rep's Agentive panel (embedded in CallFlow), then the lead.
-- Re-runnable, nothing destructive.

-- which Agentive team member a CallFlow user is; empty = matched by email
ALTER TABLE employees ADD COLUMN IF NOT EXISTS agentive_member_id integer;
CREATE UNIQUE INDEX IF NOT EXISTS employees_agentive_member_uq ON employees (agentive_member_id) WHERE agentive_member_id IS NOT NULL;

-- one row per click-to-call we start
CREATE TABLE IF NOT EXISTS agentive_calls (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  c2c_id            text UNIQUE,                       -- Agentive's c2c_… id, null until Agentive accepts
  lead_id           uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  employee_id       uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  member_id         integer NOT NULL,
  phone10           text NOT NULL,
  state             text NOT NULL DEFAULT 'starting',  -- starting | member_ringing | member_answered | customer_ringing | in_progress | held | ended | failed_to_start
  mode              text,                              -- internet | phone_bridge
  outcome           text,
  ended_by          text,
  duration_sec      integer,
  agentive_call_id  text,                              -- data.call_id, used for the recording
  last_sequence     integer NOT NULL DEFAULT 0,
  error_code        text,
  recording_status  text NOT NULL DEFAULT 'none',      -- none | copied | failed
  calls_id          uuid REFERENCES calls(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  ended_at          timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agentive_calls_lead_idx ON agentive_calls (lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agentive_calls_open_idx ON agentive_calls (employee_id) WHERE state NOT IN ('ended', 'failed_to_start');
CREATE INDEX IF NOT EXISTS agentive_calls_rec_idx ON agentive_calls (ended_at) WHERE state = 'ended' AND recording_status = 'none';

-- webhook de-duplication (Agentive repeats an event's id on every retry)
CREATE TABLE IF NOT EXISTS agentive_events (
  event_id    text PRIMARY KEY,
  type        text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload     jsonb NOT NULL
);

-- the copied recordings are calls rows like KoreCall's and OmniDim's
ALTER TABLE calls DROP CONSTRAINT IF EXISTS calls_source_check;
ALTER TABLE calls ADD CONSTRAINT calls_source_check CHECK (source IN ('korecall', 'android_app', 'omnidim', 'agentive'));
