-- ISS-1545 (REQ-116 BC-3): a workflow revision names why it was written beside who, when and what it
-- changed, so the revisions of a design read as a commit history. The reason of a decision stays in
-- `reason`; this is the writer's own, null on a revision written before it was kept.
--
-- ROLLBACK: ALTER TABLE "project_workflow_designs" DROP COLUMN IF EXISTS "change_reason";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "project_workflow_designs" ADD COLUMN IF NOT EXISTS "change_reason" text;
