-- ISS-2276 c22-c26, REQ-151: a close may name a criterion whose only gap is a timing already past as
-- accepted-missed, with its reason. The criterion retires on the closing issue holding that reason,
-- who accepted the miss, when, and the moment its timing passed, so every read shows it accepted-missed,
-- never met.
--
-- ROLLBACK: the columns are nullable and read by nothing older, so they may stay; drop the check first
-- if they must go. Re-derive the `when` at rebase with `node scripts/check-migration-order.mjs`.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "issue_criteria" ADD COLUMN IF NOT EXISTS "accepted_missed_reason" text;--> statement-breakpoint
ALTER TABLE "issue_criteria" ADD COLUMN IF NOT EXISTS "accepted_missed_by" uuid;--> statement-breakpoint
ALTER TABLE "issue_criteria" ADD COLUMN IF NOT EXISTS "accepted_missed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issue_criteria" ADD COLUMN IF NOT EXISTS "timing_passed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issue_criteria" DROP CONSTRAINT IF EXISTS "issue_criteria_accepted_missed_chk";--> statement-breakpoint
ALTER TABLE "issue_criteria" ADD CONSTRAINT "issue_criteria_accepted_missed_chk" CHECK ("accepted_missed_reason" IS NULL OR ("retired_at" IS NOT NULL AND "accepted_missed_at" IS NOT NULL AND "timing_passed_at" IS NOT NULL AND "moved_to_criterion_id" IS NULL AND "moved_to_requirement_id" IS NULL AND "accepted_missed_reason" ~ '[^[:space:]]'));
