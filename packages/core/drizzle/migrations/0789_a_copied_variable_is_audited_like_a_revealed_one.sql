-- ISS-2135 (owner ruling 2026-12-24): a person copies a secret-typed variable's value to the clipboard
-- without first showing it, through a server act, and the act is audited as `copied` beside `revealed`.
-- The audit table's act check names its closed set, so `copied` joins it.
--
-- ROLLBACK: delete the `copied` rows, then restore the check without it (0559 holds the earlier text).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "project_variable_events" DROP CONSTRAINT IF EXISTS "project_variable_events_act_chk";--> statement-breakpoint
ALTER TABLE "project_variable_events" ADD CONSTRAINT "project_variable_events_act_chk" CHECK ("act" IN ('created', 'updated', 'deleted', 'revealed', 'copied', 'proposed', 'approved', 'rejected', 'delivered'));
