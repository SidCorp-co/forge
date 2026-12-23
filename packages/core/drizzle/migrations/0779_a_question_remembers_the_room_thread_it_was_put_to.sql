-- ISS-2112 (REQ-136): a product question put to its decider in a room thread remembers which thread,
-- so the decider's reply in that thread is recorded as the answer to that question. Both columns are
-- set together or not at all. Insert-only: a question put by direct message keeps `decider_dm_rid`.
--
-- ROLLBACK: DROP INDEX "agent_questions_decider_thread_open_idx"; ALTER TABLE "agent_questions" DROP CONSTRAINT "agent_questions_decider_thread_pair_chk"; ALTER TABLE "agent_questions" DROP COLUMN "decider_thread_tmid", DROP COLUMN "decider_thread_rid";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "decider_thread_rid" text;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "decider_thread_tmid" text;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_decider_thread_pair_chk" CHECK (("decider_thread_rid" IS NULL) = ("decider_thread_tmid" IS NULL));--> statement-breakpoint
CREATE INDEX "agent_questions_decider_thread_open_idx" ON "agent_questions" USING btree ("decider_thread_rid","decider_thread_tmid") WHERE "agent_questions"."status" = 'open' and "agent_questions"."decider_thread_rid" is not null;
