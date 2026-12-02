-- ISS-1528 (reopened): the first real run left no row for a release the handler decided needed none,
-- and a handler failure left none either. The verdict CHECK now also allows `not_required` (a release
-- that touched no room agent file, with why in `reason`) and `error` (the handler failed; `reason`
-- holds the error text), so every release the replay is handed is a row.
--
-- ROLLBACK: DELETE FROM "support_replay_checks" WHERE "verdict" IN ('not_required', 'error'); then
--   ALTER TABLE "support_replay_checks" DROP CONSTRAINT "support_replay_checks_verdict_chk";
--   ALTER TABLE "support_replay_checks" ADD CONSTRAINT "support_replay_checks_verdict_chk" CHECK ("verdict" IN ('pass', 'fail', 'not_run'));

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_replay_checks" DROP CONSTRAINT IF EXISTS "support_replay_checks_verdict_chk";--> statement-breakpoint
ALTER TABLE "support_replay_checks" ADD CONSTRAINT "support_replay_checks_verdict_chk" CHECK ("verdict" IN ('pass', 'fail', 'not_run', 'not_required', 'error'));
