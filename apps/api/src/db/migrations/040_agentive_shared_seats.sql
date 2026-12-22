-- MIGRATION 040 — Two CallFlow users may use the same Agentive seat (client, 22 Dec 2026).
-- The owner's own Agentive seat is not set up for calling, so his CallFlow calls ring the seat of the login signed in on his screen.
-- Re-runnable, nothing destructive: drops only the one-seat-per-user unique index from 039.
DROP INDEX IF EXISTS employees_agentive_member_uq;
