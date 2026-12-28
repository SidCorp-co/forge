-- ISS-2280 c99 (REQ-152 BC-8): a service an `add_service` order created is a server service of the ordering project,
-- marked with that order, so later orders resolve it and `remove_service` removes only what an order added. One
-- nullable column: every service already held stays as it was, unmarked, and no order removes it. `remove_service`
-- is a write an Auto grant may name off prod, so the grants' action check takes it; every grant already held passes it.
--
-- ROLLBACK: ALTER TABLE "server_services" DROP COLUMN IF EXISTS "added_by_command_id";
-- and put back the action check without 'remove_service' (after revoking any grant naming it).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "server_services" ADD COLUMN IF NOT EXISTS "added_by_command_id" uuid REFERENCES "server_commands"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "server_auto_grants" DROP CONSTRAINT IF EXISTS "server_auto_grants_action_chk";--> statement-breakpoint
ALTER TABLE "server_auto_grants" ADD CONSTRAINT "server_auto_grants_action_chk" CHECK ("server_auto_grants"."action" IN ('set_env', 'set_command', 'restart', 'deploy', 'backup_db', 'rollback', 'add_service', 'remove_service'));
