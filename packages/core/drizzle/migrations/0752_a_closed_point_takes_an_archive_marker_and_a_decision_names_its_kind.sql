-- ISS-2040 (REQ-143 BC-7, BC-8): archive v1 and the precedent lookup's key. `archive_marked_at` is the
-- marker a closed or dropped point takes (it leaves the default read once idle one interval; nothing is
-- deleted and no decision is touched). `kind` and `kind_key` on a decision are the kind of choice it
-- settles, as its recorder worded it and the folded form a precedent lookup matches on. Both columns are
-- nullable and additive: every row written before keeps reading as it did.
--
-- ROLLBACK: DROP INDEX IF EXISTS "conversation_decisions_kind_idx";
-- ALTER TABLE "conversation_decisions" DROP COLUMN IF EXISTS "kind_key";
-- ALTER TABLE "conversation_decisions" DROP COLUMN IF EXISTS "kind";
-- ALTER TABLE "conversation_nodes" DROP COLUMN IF EXISTS "archive_marked_at";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "conversation_nodes" ADD COLUMN IF NOT EXISTS "archive_marked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD COLUMN IF NOT EXISTS "kind" text;--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD COLUMN IF NOT EXISTS "kind_key" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_decisions_kind_idx" ON "conversation_decisions" USING btree ("project_id","kind_key") WHERE state = 'effective' AND kind_key IS NOT NULL;
