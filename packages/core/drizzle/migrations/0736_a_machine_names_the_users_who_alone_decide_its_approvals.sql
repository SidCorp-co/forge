-- ISS-1868 (REQ-126 BC-6): a machine may name the users who alone decide its approvals. The empty default
-- keeps every existing machine on the project-wide servers.approve; no row is rewritten.
-- ROLLBACK: ALTER TABLE "servers" DROP COLUMN "approver_ids";
ALTER TABLE "servers" ADD COLUMN IF NOT EXISTS "approver_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];
