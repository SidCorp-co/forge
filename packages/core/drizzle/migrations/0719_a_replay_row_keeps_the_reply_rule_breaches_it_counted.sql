-- ISS-1534: a release replay reopens a reply-rule breach only where the same room and rule broke on the
-- project's previous replay too. The breaches a replay counted are kept on its row, so a repeat is read
-- from the recorded previous row. NULL means the replay counted none (not required, errored, window empty).
--
-- ROLLBACK: ALTER TABLE support_replay_checks DROP COLUMN bar_breaches;

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_replay_checks" ADD COLUMN IF NOT EXISTS "bar_breaches" jsonb;
