-- ISS-1847 (REQ-126 BC-18): a scoped access grant may be an `ssh_cert`, a one-hour SSH certificate the
-- infra agent signs on its host for a public key the person passes. A certificate is public material,
-- so the grant row holds it whole in `certificate`; core still holds no private key or CA key.
-- ROLLBACK: DELETE FROM "server_access_grants" WHERE "kind" = 'ssh_cert'; then restore the two-kind check and DROP COLUMN "certificate" (the issued certificates are lost; each has ended within the hour).
ALTER TABLE "server_access_grants" ADD COLUMN IF NOT EXISTS "certificate" text;
--> statement-breakpoint
ALTER TABLE "server_access_grants" DROP CONSTRAINT IF EXISTS "server_access_grants_kind_chk";
--> statement-breakpoint
ALTER TABLE "server_access_grants" ADD CONSTRAINT "server_access_grants_kind_chk" CHECK ("server_access_grants"."kind" IN ('db_readonly', 'app_token', 'ssh_cert'));
