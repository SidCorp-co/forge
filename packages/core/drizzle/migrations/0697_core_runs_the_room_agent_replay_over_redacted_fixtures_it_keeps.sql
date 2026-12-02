-- ISS-1528 (orchestrator ruling 2026-12-02). Core runs the export of real room threads itself and
-- keeps the redacted fixtures in its own storage, never in git, and records the per-release replay of
-- the room agent's replies on the release run:
--   support_replay_fixtures   one masked thread fixture per configured thread, rewritten on each export.
--   support_replay_checks     one conclusion per release run: pass, fail or not_run, with its findings.
-- Neither table is read by a route, tool or door; core's own process is the only reader. No row is rewritten.
--
-- ROLLBACK: DROP TABLE IF EXISTS "support_replay_checks"; DROP TABLE IF EXISTS "support_replay_fixtures";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_replay_fixtures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
	"room_id" uuid NOT NULL REFERENCES "support_rooms"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"fixture" jsonb NOT NULL,
	"exported_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_replay_fixtures_name_uq" ON "support_replay_fixtures" ("name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_replay_fixtures_project_idx" ON "support_replay_fixtures" ("project_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_replay_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
	"run_id" uuid NOT NULL,
	"version" text NOT NULL,
	"verdict" text NOT NULL,
	"reason" text NOT NULL,
	"touched" text[] DEFAULT '{}'::text[] NOT NULL,
	"threads" integer DEFAULT 0 NOT NULL,
	"replies" integer DEFAULT 0 NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reopened" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_replay_checks_verdict_chk" CHECK ("verdict" IN ('pass', 'fail', 'not_run'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_replay_checks_run_uq" ON "support_replay_checks" ("run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_replay_checks_project_idx" ON "support_replay_checks" ("project_id", "checked_at");
