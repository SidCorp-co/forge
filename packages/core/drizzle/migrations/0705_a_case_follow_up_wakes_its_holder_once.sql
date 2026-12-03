-- ISS-1536 phase 3 (REQ-110): a case's follow-up time wakes whoever holds the case, once. The moment
-- core woke the holder for the follow-up time now on the row is kept, so a due time wakes one time and
-- a new follow-up time (which clears it) can wake again. outbox_event_types takes `case.seatWoken`, the
-- event a wait or a due follow-up time wakes the case's holder by.
--
-- ROLLBACK: DELETE FROM outbox_event_types WHERE type = 'case.seatWoken'; (once no outbox row holds it)
--           ALTER TABLE "cases" DROP COLUMN IF EXISTS "follow_up_woken_at";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "follow_up_woken_at" timestamp with time zone;
--> statement-breakpoint
INSERT INTO "outbox_event_types" ("type") VALUES ('case.seatWoken') ON CONFLICT DO NOTHING;
