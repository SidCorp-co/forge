-- ISS-2414: a box registers an agent session that is not Claude Code (a Codex reviewer resumed per
-- call by a wrapper) with the project and manager it serves, and keeps its last turn and state
-- current from the session's own files. One row per project and name, written only by the box that
-- registered it. A new table, so nothing existing is touched.
--
-- ROLLBACK: DROP TABLE IF EXISTS "registered_agents"; each box keeps its registrations and reports them again.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "registered_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
	"device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"manager" text NOT NULL,
	"program" text NOT NULL,
	"session_id_file" text NOT NULL,
	"session_id" text,
	"transcript" text,
	"caller_log" text,
	"state" text NOT NULL,
	"reason" text,
	"last_turn_at" timestamp with time zone,
	"last_turn_by" text,
	"last_turn_summary" text,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"manager_told_at" timestamp with time zone,
	"manager_case_id" uuid REFERENCES "cases"("id") ON DELETE set null,
	"manager_tell_error" text,
	CONSTRAINT "registered_agents_project_name_uq" UNIQUE ("project_id", "name"),
	CONSTRAINT "registered_agents_state_chk" CHECK ("state" IN ('idle', 'working', 'failed', 'stale', 'gone')),
	CONSTRAINT "registered_agents_manager_chk" CHECK ("manager" IN ('master', 'owner')),
	CONSTRAINT "registered_agents_program_chk" CHECK ("program" IN ('codex'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "registered_agents_device_idx" ON "registered_agents" ("device_id");
