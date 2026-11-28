-- A change to a project's document made from an owner's room is recorded with the reason it was made
-- on: his own message, quoted (ISS-1487). The document row keeps only its latest revision and who wrote
-- it, so the words the change rested on had nowhere to be read.
--   project_config_changes   one row per revision a reasoned write made: the revision, the account, the
--                            settings it changed (their places, never their values) and the reason.
--                            Insert-only; a row goes only with its project.
-- No row is written here: rows are written in the document write's own transaction.
--
-- ROLLBACK: DROP TABLE project_config_changes; DROP FUNCTION project_config_change_guard();

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_config_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"config_revision" integer NOT NULL,
	"actor_user_id" uuid,
	"paths" jsonb NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_config_changes_reason_chk" CHECK (length(btrim("project_config_changes"."reason")) > 0)
);--> statement-breakpoint
ALTER TABLE "project_config_changes" DROP CONSTRAINT IF EXISTS "project_config_changes_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "project_config_changes" ADD CONSTRAINT "project_config_changes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_config_changes" DROP CONSTRAINT IF EXISTS "project_config_changes_actor_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "project_config_changes" ADD CONSTRAINT "project_config_changes_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_config_changes_project_idx" ON "project_config_changes" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION project_config_change_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'project_config_changes: % is insert-only; a change to a project''s document is a new row', OLD.id;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS project_config_changes_guard_trg ON "project_config_changes";--> statement-breakpoint
CREATE TRIGGER project_config_changes_guard_trg BEFORE UPDATE OR DELETE ON "project_config_changes" FOR EACH ROW EXECUTE FUNCTION project_config_change_guard();
