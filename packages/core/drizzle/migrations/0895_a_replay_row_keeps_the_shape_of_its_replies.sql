-- ISS-2318 (REQ-112 c5): a replay row keeps the shape counts of the recorded and the regenerated replies
-- (replies, questions, questions in the block shape, median and longest lines). Numbers only, never a
-- message. One nullable column: every existing row stays as it was and reads no shape.
--
-- ROLLBACK: ALTER TABLE "support_replay_checks" DROP COLUMN IF EXISTS "shape";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_replay_checks" ADD COLUMN IF NOT EXISTS "shape" jsonb;
