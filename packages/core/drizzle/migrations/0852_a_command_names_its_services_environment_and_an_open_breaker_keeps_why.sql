ALTER TABLE "server_services" ADD COLUMN IF NOT EXISTS "environment" text;
--> statement-breakpoint
ALTER TABLE "server_services" DROP CONSTRAINT IF EXISTS "server_services_environment_chk";
--> statement-breakpoint
ALTER TABLE "server_services" ADD CONSTRAINT "server_services_environment_chk" CHECK ("environment" IN ('dev', 'stg', 'prod'));
--> statement-breakpoint
ALTER TABLE "server_commands" ADD COLUMN IF NOT EXISTS "service_environment" text;
--> statement-breakpoint
ALTER TABLE "server_commands" DROP CONSTRAINT IF EXISTS "server_commands_service_environment_chk";
--> statement-breakpoint
ALTER TABLE "server_commands" ADD CONSTRAINT "server_commands_service_environment_chk" CHECK ("service_environment" IN ('dev', 'stg', 'prod'));
--> statement-breakpoint
ALTER TABLE "integration_connections" ADD COLUMN IF NOT EXISTS "breaker_record" jsonb;
