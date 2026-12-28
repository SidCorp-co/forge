-- ISS-2321 c11 (REQ-146 BC-2, FB-1697): a variable proposal for a credential a person asked for stands
-- on the room message or case they asked in, in place of an issue that holds no work. It names an issue,
-- an ask, or both, never neither; `asked_by` is the person who asked, where the message's author is linked.
--
-- ROLLBACK: DELETE FROM project_variable_proposals WHERE issue_id IS NULL;
--   ALTER TABLE project_variable_proposals DROP CONSTRAINT project_variable_proposals_anchor_chk,
--   DROP CONSTRAINT project_variable_proposals_asked_chk, DROP COLUMN asked_kind, DROP COLUMN asked_ref,
--   DROP COLUMN asked_by, ALTER COLUMN issue_id SET NOT NULL;

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "project_variable_proposals" ALTER COLUMN "issue_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "project_variable_proposals" ADD COLUMN "asked_kind" text;--> statement-breakpoint
ALTER TABLE "project_variable_proposals" ADD COLUMN "asked_ref" uuid;--> statement-breakpoint
ALTER TABLE "project_variable_proposals" ADD COLUMN "asked_by" uuid REFERENCES "users"("id") ON DELETE set null;--> statement-breakpoint
ALTER TABLE "project_variable_proposals" ADD CONSTRAINT "project_variable_proposals_asked_chk" CHECK (("asked_kind" IS NULL) = ("asked_ref" IS NULL) AND ("asked_kind" IS NULL OR "asked_kind" IN ('message', 'case')));--> statement-breakpoint
ALTER TABLE "project_variable_proposals" ADD CONSTRAINT "project_variable_proposals_anchor_chk" CHECK ("issue_id" IS NOT NULL OR "asked_ref" IS NOT NULL);
