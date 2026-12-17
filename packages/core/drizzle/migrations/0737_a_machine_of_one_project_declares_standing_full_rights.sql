-- ISS-1875 (REQ-132 BC-6): a machine that holds one project may declare standing full rights for that
-- project's agent. The default keeps every existing machine without it; no row is rewritten.
-- ROLLBACK: ALTER TABLE "servers" DROP COLUMN "standing_full_rights";
ALTER TABLE "servers" ADD COLUMN IF NOT EXISTS "standing_full_rights" boolean NOT NULL DEFAULT false;
