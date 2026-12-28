-- ISS-2304 r13: the owed read answers from a kept composition unless an owed-changing write landed on
-- the project since it began (`masters/owed-written.ts:owedWrittenBetween`), and one of those writes is
-- a room post, settle or message in `support_actions`. No index led with `project_id`, so that check
-- scanned the whole table on every owed read that found no other write.
--
-- Migrations run in one transaction, so CREATE INDEX (not CONCURRENTLY) takes a SHARE lock on
-- support_actions for its build: writes to it wait, reads go on.
--
-- ROLLBACK: DROP INDEX IF EXISTS "support_actions_project_created_idx";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_actions_project_created_idx" ON "support_actions" USING btree ("project_id","created_at");
