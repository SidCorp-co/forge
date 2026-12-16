-- ISS-1847 (REQ-126): a command or access grant the infra agent claimed and never reported stood
-- running or issuing for good. The claim now carries its time, so core closes a lapsed one failed
-- (CLAIM_LEASE_MS in servers/rules.ts). A row already running or issuing takes its own earliest
-- time as the claim, so a stuck one is closed by the first read after this lands.
-- ROLLBACK: ALTER TABLE "server_commands" DROP COLUMN IF EXISTS "claimed_at"; ALTER TABLE "server_access_grants" DROP COLUMN IF EXISTS "claimed_at" (the claim time is lost; no row is).
ALTER TABLE "server_commands" ADD COLUMN IF NOT EXISTS "claimed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "server_access_grants" ADD COLUMN IF NOT EXISTS "claimed_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "server_commands" SET "claimed_at" = COALESCE("decided_at", "created_at") WHERE "state" = 'running' AND "claimed_at" IS NULL;
--> statement-breakpoint
UPDATE "server_access_grants" SET "claimed_at" = "created_at" WHERE "state" = 'issuing' AND "claimed_at" IS NULL;
