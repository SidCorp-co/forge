-- ISS-2391 (REQ-107 BC-3): a case keeps the member's room message it was opened from, so whoever
-- resolves it tells the asker in their own thread. All three columns or none; a case opened before
-- this, or by no member's message, holds none and nothing is backfilled.
--
-- ROLLBACK: ALTER TABLE "cases" DROP COLUMN "origin_rid", DROP COLUMN "origin_thread",
-- DROP COLUMN "origin_message_id";
ALTER TABLE "cases" ADD COLUMN "origin_rid" text;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "origin_thread" text;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "origin_message_id" text;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_origin_chk" CHECK (num_nonnulls("origin_rid", "origin_thread", "origin_message_id") IN (0, 3));
