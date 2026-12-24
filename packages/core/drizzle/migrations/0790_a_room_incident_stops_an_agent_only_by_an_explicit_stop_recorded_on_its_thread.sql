-- ISS-2138 (REQ-138 revision 4; owner, 2026-12-24 04:1xZ, message eRYZW5v2YonEgdcKn): a complaint pauses nothing.
-- An incident puts its thread in careful mode; the agent stops posting in that thread only on an explicit stop
-- ('dừng', 'stop') said there by a binding or org owner or by the author of a quoted complaint, and core records it
-- here, with who said it and the message. `state` stays standing/resumed: a stopped incident is a standing one with
-- `stopped_at` set, and the same people's word on it still ends it.
--
-- ROLLBACK: the columns are nullable and read by nothing before this release; they may stay.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD COLUMN IF NOT EXISTS "stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD COLUMN IF NOT EXISTS "stopped_by" uuid REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD COLUMN IF NOT EXISTS "stop_message_id" text;--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD COLUMN IF NOT EXISTS "stop_word" text;
