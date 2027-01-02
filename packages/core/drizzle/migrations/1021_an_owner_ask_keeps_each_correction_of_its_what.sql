-- ISS-2433 (FB-1942): an owner ask's `what` was fixed at filing, so a reason the record later
-- overtook was repeated to the owner. Its carrier now corrects the `what` through the update door,
-- and the ask keeps each replaced `what` with who replaced it, when and why. One column with a
-- constant default: every existing ask reads no correction.
--
-- ROLLBACK: ALTER TABLE "support_owner_asks" DROP COLUMN IF EXISTS "what_corrections";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_owner_asks" ADD COLUMN IF NOT EXISTS "what_corrections" jsonb DEFAULT '[]'::jsonb NOT NULL;
