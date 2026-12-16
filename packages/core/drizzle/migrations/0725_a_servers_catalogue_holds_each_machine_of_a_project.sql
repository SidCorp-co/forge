-- ISS-1847 (REQ-126): the servers catalogue. One row per machine, its project, environment and holder;
-- no secret column. The name is unique over every project so a command naming a machine of another
-- project is refused naming that project, never read as a second machine.
-- ROLLBACK: DROP TABLE IF EXISTS "servers" (the catalogue rows are lost; nothing else references them).
CREATE TABLE IF NOT EXISTS "servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"role" text NOT NULL,
	"kind" text NOT NULL,
	"environment" text NOT NULL,
	"holder_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "servers_kind_chk" CHECK ("servers"."kind" IN ('docker', 'k8s', 'coolify', 'host')),
	CONSTRAINT "servers_environment_chk" CHECK ("servers"."environment" IN ('dev', 'stg', 'prod'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "servers" ADD CONSTRAINT "servers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "servers" ADD CONSTRAINT "servers_holder_id_users_id_fk" FOREIGN KEY ("holder_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "servers_name_uq" ON "servers" USING btree ("name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "servers_project_idx" ON "servers" USING btree ("project_id","name");
