-- ISS-2356: a box act record stored, in plain text, a secret value Forge handed a run, typed into an
-- ordinary field. A project admin redacts one field of a stored act through a door, and the act keeps
-- who redacted which field, when and why. One column with a constant default: every existing act
-- reads no redaction.
--
-- ROLLBACK: ALTER TABLE "box_acts" DROP COLUMN IF EXISTS "redactions";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "box_acts" ADD COLUMN IF NOT EXISTS "redactions" jsonb DEFAULT '[]'::jsonb NOT NULL;
