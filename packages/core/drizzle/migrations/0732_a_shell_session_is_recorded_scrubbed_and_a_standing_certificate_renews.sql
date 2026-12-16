-- ISS-1847 (REQ-126 BC-8, BC-15, BC-18): a standing ssh_cert chain (its renewals share standing_id and
-- stop at standing_until), a root_session access kind (the approval a recorded host-root session needs),
-- and recorded shell sessions whose entries are scrubbed of secrets before they are stored.
-- ROLLBACK: DROP TABLE "server_session_entries"; DROP TABLE "server_sessions"; DELETE FROM "server_access_grants" WHERE "kind" = 'root_session'; restore the three-kind check; DROP COLUMN "standing_until", "standing_id" (the recorded sessions are lost).
ALTER TABLE "server_access_grants" ADD COLUMN IF NOT EXISTS "standing_until" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "server_access_grants" ADD COLUMN IF NOT EXISTS "standing_id" uuid;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_access_grants_standing_idx" ON "server_access_grants" USING btree ("standing_id","created_at");
--> statement-breakpoint
ALTER TABLE "server_access_grants" DROP CONSTRAINT IF EXISTS "server_access_grants_kind_chk";
--> statement-breakpoint
ALTER TABLE "server_access_grants" ADD CONSTRAINT "server_access_grants_kind_chk" CHECK ("server_access_grants"."kind" IN ('db_readonly', 'app_token', 'ssh_cert', 'root_session'));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "server_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"server_id" uuid,
	"server_name" text NOT NULL,
	"environment" text NOT NULL,
	"grant_id" uuid NOT NULL,
	"level" text NOT NULL,
	"actor_id" uuid,
	"opened_by" uuid,
	"state" text DEFAULT 'open' NOT NULL,
	"entry_count" integer DEFAULT 0 NOT NULL,
	"end_reason" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "server_sessions_state_chk" CHECK ("server_sessions"."state" IN ('open', 'closed', 'cut'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "server_session_entries" (
	"session_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_session_entries_session_id_seq_pk" PRIMARY KEY("session_id","seq")
);
--> statement-breakpoint
ALTER TABLE "server_sessions" ADD CONSTRAINT "server_sessions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_sessions" ADD CONSTRAINT "server_sessions_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_sessions" ADD CONSTRAINT "server_sessions_grant_id_server_access_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."server_access_grants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_sessions" ADD CONSTRAINT "server_sessions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_sessions" ADD CONSTRAINT "server_sessions_opened_by_users_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_session_entries" ADD CONSTRAINT "server_session_entries_session_id_server_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."server_sessions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_sessions_project_idx" ON "server_sessions" USING btree ("project_id","started_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_sessions_grant_idx" ON "server_sessions" USING btree ("grant_id","state");
