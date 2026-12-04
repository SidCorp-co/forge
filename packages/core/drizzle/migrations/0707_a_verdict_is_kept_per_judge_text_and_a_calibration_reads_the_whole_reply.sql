-- ISS-1566 (REQ-117, owner calibration 2026-12-04): a semantic verdict is kept per reply AND the version of
-- the judge text that read it (`text_version`, a short hash of the served text), so a changed text reads a
-- reply again and the old verdict stays; the calibration reads the verdicts of the current text. A
-- calibration run keeps the whole-reply agreement beside the per-test one (`whole_agreement`) and the text
-- version it measured. Rows read before versions carry `legacy`, which no served text ever equals: they are
-- kept, and read by nothing. Two columns added to each table, one unique index replaced; no row is deleted.
--
-- ROLLBACK: DROP INDEX IF EXISTS "support_semantic_verdicts_reply_version_uq";
--   (delete the rows whose text_version is not 'legacy' first: one reply then holds one row)
--   DELETE FROM "support_semantic_verdicts" WHERE "text_version" <> 'legacy';
--   CREATE UNIQUE INDEX IF NOT EXISTS "support_semantic_verdicts_reply_uq" ON "support_semantic_verdicts" ("reply_action_id");
--   ALTER TABLE "support_semantic_verdicts" DROP COLUMN "text_version";
--   ALTER TABLE "support_judge_calibrations" DROP COLUMN "whole_agreement", DROP COLUMN "text_version";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_semantic_verdicts" ADD COLUMN IF NOT EXISTS "text_version" text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "support_semantic_verdicts_reply_uq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_semantic_verdicts_reply_version_uq" ON "support_semantic_verdicts" ("reply_action_id", "text_version");--> statement-breakpoint
ALTER TABLE "support_judge_calibrations" ADD COLUMN IF NOT EXISTS "whole_agreement" jsonb;--> statement-breakpoint
ALTER TABLE "support_judge_calibrations" ADD COLUMN IF NOT EXISTS "text_version" text DEFAULT 'legacy' NOT NULL;
