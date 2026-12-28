-- ISS-2338 c3, ISS-2280 c97 (REQ-152 BC-6): a server command keeps the exit code its run reported as its own
-- column, so a succeeded exec reads it afterwards as a failed one does, and the declared read an order ran by
-- name, so the service history names the read beside who, when and the outcome. Two nullable columns: every
-- existing row stays as it was, a command that ran no process (a restart, a logs read) keeps a null exit code.
-- ISS-2280 c99 (REQ-152 BC-8): `add_service`, a new compose service on a docker machine, is a write an Auto grant
-- may name off prod, so the grants' action check takes it; every grant already held still passes it.
--
-- ROLLBACK: ALTER TABLE "server_commands" DROP COLUMN IF EXISTS "exit_code", DROP COLUMN IF EXISTS "read_name";
-- and put back the action check without 'add_service' (after revoking any grant naming it).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "server_commands" ADD COLUMN IF NOT EXISTS "exit_code" integer;--> statement-breakpoint
ALTER TABLE "server_commands" ADD COLUMN IF NOT EXISTS "read_name" text;--> statement-breakpoint
ALTER TABLE "server_auto_grants" DROP CONSTRAINT IF EXISTS "server_auto_grants_action_chk";--> statement-breakpoint
ALTER TABLE "server_auto_grants" ADD CONSTRAINT "server_auto_grants_action_chk" CHECK ("server_auto_grants"."action" IN ('set_env', 'set_command', 'restart', 'deploy', 'backup_db', 'rollback', 'add_service'));
