-- ISS-1847 (REQ-126 BC-4..7, BC-15, BC-23..26): the history ledger of infrastructure commands (one row
-- per command, order to result) and the Auto grants that let one grantee run a prod write without a
-- per-command approval until a given time. Neither table has a secret column.
-- ROLLBACK: DROP TABLE IF EXISTS "server_commands"; DROP TABLE IF EXISTS "server_auto_grants" (the ledger and the grants are lost; nothing else references them).
CREATE TABLE IF NOT EXISTS "server_auto_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"action" text NOT NULL,
	"grantee_id" uuid NOT NULL,
	"granted_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_auto_grants_action_chk" CHECK ("server_auto_grants"."action" IN ('set_env', 'set_command', 'restart', 'deploy', 'backup_db', 'rollback')),
	CONSTRAINT "server_auto_grants_environment_chk" CHECK ("server_auto_grants"."environment" IN ('dev', 'stg', 'prod'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "server_commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"server_id" uuid,
	"server_name" text NOT NULL,
	"environment" text NOT NULL,
	"action" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text NOT NULL,
	"mode" text NOT NULL,
	"actor_id" uuid,
	"actor_agency" text,
	"approver_id" uuid,
	"decision_note" text,
	"grant_id" uuid,
	"before" jsonb,
	"after" jsonb,
	"result" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "server_commands_state_chk" CHECK ("server_commands"."state" IN ('waiting_approval', 'approved', 'rejected', 'running', 'succeeded', 'failed')),
	CONSTRAINT "server_commands_mode_chk" CHECK ("server_commands"."mode" IN ('immediate', 'approved', 'auto'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_auto_grants" ADD CONSTRAINT "server_auto_grants_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_auto_grants" ADD CONSTRAINT "server_auto_grants_grantee_id_users_id_fk" FOREIGN KEY ("grantee_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_auto_grants" ADD CONSTRAINT "server_auto_grants_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_auto_grants" ADD CONSTRAINT "server_auto_grants_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_commands" ADD CONSTRAINT "server_commands_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_commands" ADD CONSTRAINT "server_commands_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_commands" ADD CONSTRAINT "server_commands_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_commands" ADD CONSTRAINT "server_commands_approver_id_users_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_commands" ADD CONSTRAINT "server_commands_grant_id_server_auto_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."server_auto_grants"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_commands_project_idx" ON "server_commands" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_commands_server_idx" ON "server_commands" USING btree ("project_id","server_name","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_auto_grants_project_idx" ON "server_auto_grants" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_auto_grants_cell_idx" ON "server_auto_grants" USING btree ("project_id","environment","action","grantee_id");
