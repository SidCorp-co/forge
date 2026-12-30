-- ISS-2282 c36, c54: a park that names a person Forge matches to no member is still the master's to
-- relay, never to decide. `agent_questions.waits_on_name` keeps the name it gave, so the master's brief
-- lists the question as waiting on that person, and the park's answer says it back. It is only ever set
-- on a `master_or_peer` question asked of no member.
--
-- ROLLBACK: the column is nullable and read by nothing older, so it may stay; drop the check first if
-- it must go. Re-derive the `when` at rebase with `node scripts/check-migration-order.mjs`.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN IF NOT EXISTS "waits_on_name" text;--> statement-breakpoint
ALTER TABLE "agent_questions" DROP CONSTRAINT IF EXISTS "agent_questions_waits_on_name_chk";--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_waits_on_name_chk" CHECK ("waits_on_name" IS NULL OR ("blocker_kind" = 'master_or_peer' AND "asked_of_user_id" IS NULL));
