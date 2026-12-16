-- ISS-1847 (REQ-126 BC-15): a recorded session's lines (a kubectl argv, a docker exec) are ordered in core
-- and claimed and reported by the machine's agent. The raw line is kept only until its run ends; the
-- history keeps the scrubbed text.
-- ROLLBACK: DROP TABLE "server_session_lines" (the lines ordered and not yet run are lost; the recorded entries stay).
CREATE TABLE IF NOT EXISTS "server_session_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"server_name" text NOT NULL,
	"environment" text NOT NULL,
	"kind" text NOT NULL,
	"line" jsonb,
	"text" text NOT NULL,
	"mode" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"ordered_by" uuid,
	"claimed_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_session_lines_state_chk" CHECK ("server_session_lines"."state" IN ('pending', 'running', 'done', 'failed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "server_session_lines" ADD CONSTRAINT "server_session_lines_session_id_server_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."server_sessions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_session_lines" ADD CONSTRAINT "server_session_lines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_session_lines" ADD CONSTRAINT "server_session_lines_ordered_by_users_id_fk" FOREIGN KEY ("ordered_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_session_lines_state_idx" ON "server_session_lines" USING btree ("project_id","state","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_session_lines_session_idx" ON "server_session_lines" USING btree ("session_id","state");
