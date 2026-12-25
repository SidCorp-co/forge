-- ISS-2259: a project whose master cannot be placed raises one alert per outage. `master_outages` is
-- the dedupe record (one open row per project, closed when the master is placed again), and a box
-- that is still inside its bound of failed starts says so on its heartbeat, recorded as the master
-- failure kind `placement_failing`. Additive: no row is rewritten, and every row that stood reads
-- under the widened check.
--
-- ROLLBACK: DROP TABLE master_outages; DELETE FROM master_failures WHERE kind = 'placement_failing';
-- then restore the kind check to the four earlier kinds.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "master_outages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "trigger" text NOT NULL,
  "detail" text NOT NULL,
  "entity_id" text NOT NULL,
  "opened_at" timestamp with time zone DEFAULT now() NOT NULL,
  "alerted_at" timestamp with time zone,
  "recovered_at" timestamp with time zone,
  "recovery_told_at" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "master_outages_one_open_uq" ON "master_outages" ("project_id") WHERE recovered_at IS NULL;--> statement-breakpoint
ALTER TABLE "master_failures" DROP CONSTRAINT IF EXISTS "master_failures_kind_chk";--> statement-breakpoint
ALTER TABLE "master_failures" ADD CONSTRAINT "master_failures_kind_chk" CHECK ("kind" IN ('pane_dead', 'mcp_disconnected', 'login_expired', 'placement_stopped', 'placement_failing'));
