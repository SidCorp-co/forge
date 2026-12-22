-- ISS-1978 (REQ-136 BC-7): `decider_dm_rid` is the chat server's own id of the direct room a product
-- question was put to its decider in, so the decider's reply there is read as the answer to that question
-- and not dropped as a message in a room no binding names. Nullable and additive: a question put in a
-- room, or asked before this, holds none and reads as it did.
--
-- ROLLBACK: DROP INDEX IF EXISTS "agent_questions_decider_dm_open_idx";
-- ALTER TABLE "agent_questions" DROP COLUMN IF EXISTS "decider_dm_rid";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN IF NOT EXISTS "decider_dm_rid" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_questions_decider_dm_open_idx" ON "agent_questions" USING btree ("decider_dm_rid") WHERE status = 'open' AND decider_dm_rid IS NOT NULL;
