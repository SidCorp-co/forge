-- ISS-2347 (REQ-160 BC-1..3, FB-1733): a server order at waiting_approval tells its approvers once
-- at once and once more 30 minutes later (`servers/order-wait-notices.ts:tellWaitingOrders`); the
-- two stamps are what keeps each notice to one. A case may seat the approver of one waiting order,
-- named on the case, and is resolved once that order leaves waiting (`cases/order-settle.ts`).
-- No foreign key from cases to server_commands: a withdrawn order whose row is gone still closes its
-- case as withdrawn, which a SET NULL would lose.
--
-- ROLLBACK: DROP INDEX IF EXISTS "cases_order_open_idx"; DROP INDEX IF EXISTS "server_commands_waiting_idx";
-- ALTER TABLE "cases" DROP COLUMN "server_command_id";
-- ALTER TABLE "server_commands" DROP COLUMN "approvers_told_at", DROP COLUMN "approvers_reminded_at";
-- and the role check back without 'approver'.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "server_commands" ADD COLUMN IF NOT EXISTS "approvers_told_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_commands" ADD COLUMN IF NOT EXISTS "approvers_reminded_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_commands_waiting_idx" ON "server_commands" USING btree ("created_at") WHERE "state" = 'waiting_approval';--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN IF NOT EXISTS "server_command_id" uuid;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cases_order_open_idx" ON "cases" USING btree ("server_command_id") WHERE "server_command_id" IS NOT NULL AND "state" <> 'resolved';--> statement-breakpoint
ALTER TABLE "case_participants" DROP CONSTRAINT IF EXISTS "case_participants_role_chk";--> statement-breakpoint
ALTER TABLE "case_participants" ADD CONSTRAINT "case_participants_role_chk" CHECK ("role" IN ('asker', 'room_agent', 'master', 'owner', 'peer_master', 'approver'));
