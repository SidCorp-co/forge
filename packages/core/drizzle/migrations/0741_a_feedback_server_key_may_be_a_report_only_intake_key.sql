-- A feedback server key has a scope (ISS-1975, REQ-134): `filing` is the key ISS-922 made, which
-- files into its project and reads where an item it filed stands; `report` is a client app's intake
-- key, which files one report through `POST /api/projects/:id/feedback/report` and reads nothing
-- back. Every key that exists today is a `filing` key and stays one. No row is skipped or changed
-- beyond the new column's default.
--
-- ROLLBACK: ALTER TABLE "feedback_server_keys" DROP COLUMN IF EXISTS "scope";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "feedback_server_keys" ADD COLUMN IF NOT EXISTS "scope" text DEFAULT 'filing' NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_server_keys" ADD CONSTRAINT "feedback_server_keys_scope_chk" CHECK ("feedback_server_keys"."scope" IN ('filing', 'report'));
