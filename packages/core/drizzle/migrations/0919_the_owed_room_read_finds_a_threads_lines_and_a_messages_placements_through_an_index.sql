-- ISS-2304 r22: the owed read right after a room write reads the room parts again in the request, and on
-- forge-dev each took 4 s. Four lookups had no index. A message's placements (`support/placed-owner.ts`,
-- `support/placed-exchange.ts`) are found by `message_id`, which `conversation_placements` indexes only
-- behind `conversation_id`: every check hashed the placements, messages and points of every project.
-- A thread's lines (`support/master-thread-read.ts:threadPostsEach`, `master-voice-person.ts`,
-- `master-context-linked.ts`) are found by room and thread, which only `support_actions_room_created_idx`
-- led to: every thread read walked the room's whole history, as did the bot accounts of a room
-- (`master-voice-person.ts:personsReading`) and a thread's root a master posted (`master-context-linked.ts`).
--
-- Migrations run in one transaction, so CREATE INDEX (not CONCURRENTLY) takes a SHARE lock on each
-- table for its build: writes to it wait, reads go on.
--
-- ROLLBACK: DROP INDEX IF EXISTS "conversation_placements_message_idx"; DROP INDEX IF EXISTS "support_actions_room_thread_created_idx";
-- DROP INDEX IF EXISTS "support_actions_bot_key_idx"; DROP INDEX IF EXISTS "support_actions_post_external_idx";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_placements_message_idx" ON "conversation_placements" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_actions_room_thread_created_idx" ON "support_actions" USING btree ("room_id","thread","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_actions_bot_key_idx" ON "support_actions" USING btree ("room_id","actor_key") WHERE "kind" = 'message_in' AND ("input"->>'bot') = 'true';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_actions_post_external_idx" ON "support_actions" USING btree ("room_id","external_id") WHERE "tool" = 'master_post';
