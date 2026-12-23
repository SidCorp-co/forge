-- ISS-2094 criterion 17: the plain-words name a master chooses for a run it declares, kept on the run's
-- session. NULL for a run declared with none, which is named by its work as before; no row is rewritten.
--
-- ROLLBACK: ALTER TABLE agent_sessions DROP COLUMN IF EXISTS run_name;
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "run_name" text;
