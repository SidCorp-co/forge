-- ISS-2283 c137 (FB-1892): a master records, with its reason, that a room incident is not about its
-- agent, and it leaves the master's brief; an explicit stop said after it makes it stand again and keeps the record.
-- ROLLBACK: UPDATE "support_room_incidents" SET "state" = 'standing' WHERE "state" = 'settled'; then drop the settled check, the three columns, and restore the state check to ('standing', 'resumed').
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD COLUMN IF NOT EXISTS "settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD COLUMN IF NOT EXISTS "settled_by" uuid REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD COLUMN IF NOT EXISTS "settle_reason" text;--> statement-breakpoint
ALTER TABLE "support_room_incidents" DROP CONSTRAINT IF EXISTS "support_room_incidents_state_chk";--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD CONSTRAINT "support_room_incidents_state_chk" CHECK ("state" IN ('standing', 'resumed', 'settled'));--> statement-breakpoint
ALTER TABLE "support_room_incidents" DROP CONSTRAINT IF EXISTS "support_room_incidents_settled_chk";--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD CONSTRAINT "support_room_incidents_settled_chk" CHECK (("state" <> 'settled' OR "settled_at" IS NOT NULL) AND ("settled_at" IS NULL) = ("settle_reason" IS NULL));
