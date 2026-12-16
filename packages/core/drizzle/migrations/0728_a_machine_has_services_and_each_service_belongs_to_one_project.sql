-- ISS-1847 (REQ-126 BC-29): a machine has services and each service belongs to exactly one project.
-- Every machine already declared keeps its row and gains one service of its own name for the project it
-- was declared under, so no machine is lost and every command that named it still resolves. The
-- machine's project_id stays: it is the project responsible for the machine. server_commands gains
-- the service a command was ordered for (null on every row that predates services).
-- The migration aborts naming the machine when a row cannot be represented as a service.
-- ROLLBACK: DROP TABLE IF EXISTS "server_services"; ALTER TABLE "server_commands" DROP COLUMN IF EXISTS "service_name" (the services and the service name on the history are lost; each machine keeps its own project).
CREATE TABLE IF NOT EXISTS "server_services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"server_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_services" ADD CONSTRAINT "server_services_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "server_services" ADD CONSTRAINT "server_services_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "server_services_name_uq" ON "server_services" USING btree ("server_id","name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_services_project_idx" ON "server_services" USING btree ("project_id","server_id");
--> statement-breakpoint
ALTER TABLE "server_commands" ADD COLUMN IF NOT EXISTS "service_name" text;
--> statement-breakpoint
INSERT INTO "server_services" ("server_id", "project_id", "name")
SELECT s."id", s."project_id", s."name" FROM "servers" s
WHERE NOT EXISTS (SELECT 1 FROM "server_services" v WHERE v."server_id" = s."id" AND v."name" = s."name");
--> statement-breakpoint
DO $$
DECLARE missing text;
BEGIN
  SELECT s."name" INTO missing FROM "servers" s
  WHERE NOT EXISTS (SELECT 1 FROM "server_services" v WHERE v."server_id" = s."id" AND v."project_id" = s."project_id")
  LIMIT 1;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'migration 0728: server % could not be given a service of its own project; fix that row before the deploy', missing;
  END IF;
END $$;
