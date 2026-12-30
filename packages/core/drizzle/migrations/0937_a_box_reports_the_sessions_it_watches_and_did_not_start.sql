-- ISS-2384: a box watches a Claude Code session it did not start (an operator's ops session in a tmux
-- socket of its own) and reports its health: alive, waiting on its prompt, stuck naming the dialog,
-- gone, or released. One row per box and name, written only by that box's report. A new table, so
-- nothing existing is touched.
--
-- ROLLBACK: DROP TABLE IF EXISTS "adopted_sessions"; the watches stay on each box and are reported again.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "adopted_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"folder" text NOT NULL,
	"role" text NOT NULL,
	"socket" text NOT NULL,
	"target" text NOT NULL,
	"attach_command" text NOT NULL,
	"state" text NOT NULL,
	"dialog" jsonb,
	"pane" jsonb,
	"last_activity_at" timestamp with time zone,
	"adopted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"gone_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	CONSTRAINT "adopted_sessions_device_name_uq" UNIQUE ("device_id", "name"),
	CONSTRAINT "adopted_sessions_state_chk" CHECK ("state" IN ('alive', 'waiting_prompt', 'stuck', 'gone', 'released'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "adopted_sessions_device_listed_idx" ON "adopted_sessions" ("device_id") WHERE "released_at" IS NULL;
