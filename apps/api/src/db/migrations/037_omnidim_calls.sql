-- MIGRATION 037 — OmniDim's AI calls are saved as calls too (client, 5 Dec 2026): they show in Recordings and in the
-- OmniDim user's report like any rep's calls. Re-runnable.
ALTER TABLE calls DROP CONSTRAINT IF EXISTS calls_source_check;
ALTER TABLE calls ADD CONSTRAINT calls_source_check CHECK (source IN ('korecall', 'android_app', 'omnidim'));
