-- ISS-1847 (REQ-126 BC-27, BC-28): a scoped access grant (a read-only database account or a token for
-- named apps) is one row: kind, scope, expiry, approval, an opaque handle and the host path the grantee
-- reads the credential from. The table has no column that could hold a credential.
-- ROLLBACK: DROP TABLE IF EXISTS "server_access_grants" (the grants are lost; the credentials on the host expire on their own date; nothing else references them).
CREATE TABLE IF NOT EXISTS "server_access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"server_id" uuid,
	"server_name" text NOT NULL,
	"environment" text NOT NULL,
	"kind" text NOT NULL,
	"scope" jsonb NOT NULL,
	"state" text NOT NULL,
	"grantee_id" uuid NOT NULL,
	"grantee_agency" text,
	"approver_id" uuid,
	"decision_note" text,
	"handle" text,
	"handoff_path" text,
	"result" text,
	"expires_at" timestamp with time zone NOT NULL,
	"issued_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"dropped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_access_grants_state_chk" CHECK ("server_access_grants"."state" IN ('waiting_approval', 'approved', 'rejected', 'issuing', 'active', 'failed')),
	CONSTRAINT "server_access_grants_kind_chk" CHECK ("server_access_grants"."kind" IN ('db_readonly', 'app_token'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_access_grants" ADD CONSTRAINT "server_access_grants_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_access_grants" ADD CONSTRAINT "server_access_grants_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_access_grants" ADD CONSTRAINT "server_access_grants_grantee_id_users_id_fk" FOREIGN KEY ("grantee_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_access_grants" ADD CONSTRAINT "server_access_grants_approver_id_users_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_access_grants" ADD CONSTRAINT "server_access_grants_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_access_grants_project_idx" ON "server_access_grants" USING btree ("project_id","created_at");
