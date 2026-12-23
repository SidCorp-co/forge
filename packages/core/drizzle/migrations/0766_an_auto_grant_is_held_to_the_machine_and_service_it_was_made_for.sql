-- ISS-2044 (REQ-126 BC-25): an Auto grant made for one service of one machine is held to it. Before this
-- a grant that named a machine was kept as the whole cell (project x environment x action), so it ran
-- without approval on every machine of the project's cell. `server_name` and `service_name` are both set
-- (held to that service) or both null (every machine of the cell). A row made before this keeps null: what
-- it was asked for was never recorded, and it already ran on the whole cell; it ends at its own expiry.
--
-- ROLLBACK: UPDATE server_auto_grants SET revoked_at = now() WHERE server_name IS NOT NULL AND revoked_at IS NULL; ALTER TABLE server_auto_grants DROP CONSTRAINT IF EXISTS server_auto_grants_scope_chk; ALTER TABLE server_auto_grants DROP COLUMN IF EXISTS server_name, DROP COLUMN IF EXISTS service_name; (the revoke first: without the columns a held grant would read as the whole cell).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "server_auto_grants" ADD COLUMN "server_name" text;--> statement-breakpoint
ALTER TABLE "server_auto_grants" ADD COLUMN "service_name" text;--> statement-breakpoint
ALTER TABLE "server_auto_grants" ADD CONSTRAINT "server_auto_grants_scope_chk" CHECK (("server_auto_grants"."server_name" IS NULL) = ("server_auto_grants"."service_name" IS NULL));
