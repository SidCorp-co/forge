-- Whether an issue's change is one a user can see (ISS-1992, REQ-137 BC-1). Set by the project's
-- lead or a reviewer, never by the builder (`issues/user-visible-routes.ts`); NULL is unmarked, so no
-- existing row is read as either. `user_visible_by` is who marked it and `user_visible_at` when.
--
-- ROLLBACK: ALTER TABLE "issues" DROP COLUMN IF EXISTS "user_visible", DROP COLUMN IF EXISTS "user_visible_by", DROP COLUMN IF EXISTS "user_visible_at";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "user_visible" boolean;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "user_visible_by" uuid REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "user_visible_at" timestamp with time zone;
