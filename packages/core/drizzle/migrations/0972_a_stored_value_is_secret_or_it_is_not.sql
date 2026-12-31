-- One kind of stored entry with a secret flag (ISS-2407, owner 2026-12-31): `type` plain | secret | file
-- becomes `secret`. A file was a secret value holding a file's content, so both become secret = true;
-- no row is lost and no value is touched. The type checks admit only those three, so every row has
-- one answer. A proposal to delete carries no type and keeps none.
--
-- ROLLBACK: add `type` back, set it to 'secret' where `secret` and 'plain' where not, restore the two
-- type checks and the scope check, drop `secret`.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "project_variables" ADD COLUMN "secret" boolean;--> statement-breakpoint
UPDATE "project_variables" SET "secret" = ("type" <> 'plain');--> statement-breakpoint
ALTER TABLE "project_variables" ALTER COLUMN "secret" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "project_variables" DROP CONSTRAINT "project_variables_secret_scope_chk";--> statement-breakpoint
ALTER TABLE "project_variables" DROP CONSTRAINT "project_variables_type_chk";--> statement-breakpoint
ALTER TABLE "project_variables" DROP COLUMN "type";--> statement-breakpoint
ALTER TABLE "project_variables" ADD CONSTRAINT "project_variables_secret_scope_chk" CHECK ("secret_scope" = 'var' OR ("secret" AND "environment" IS NULL AND "protected" = false));--> statement-breakpoint
ALTER TABLE "project_variable_proposals" ADD COLUMN "secret" boolean;--> statement-breakpoint
UPDATE "project_variable_proposals" SET "secret" = ("type" <> 'plain') WHERE "type" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "project_variable_proposals" DROP COLUMN "type";
