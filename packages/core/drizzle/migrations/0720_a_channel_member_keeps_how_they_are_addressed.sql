-- ISS-1741: a channel member holds the form of address a person gave or confirmed (`anh Thanh`), so a
-- room agent never makes a name or its tone marks from a username. NULL means none is held.
--
-- ROLLBACK: ALTER TABLE support_channel_members DROP COLUMN address;

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_channel_members" ADD COLUMN IF NOT EXISTS "address" text;
