-- ISS-1633 (REQ-122 BC-5): a master pass records the tier its session was started on, `small` for a
-- pass that only reads state or triages and `large` for code and decisions, so the choice is visible on the
-- pass record. Null on every earlier pass and on a pass whose box did not say.
--
-- ROLLBACK: ALTER TABLE "master_passes" DROP CONSTRAINT "master_passes_model_chk", DROP COLUMN "model";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "master_passes" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "master_passes" ADD CONSTRAINT "master_passes_model_chk" CHECK ("model" IS NULL OR "model" IN ('small', 'large'));
