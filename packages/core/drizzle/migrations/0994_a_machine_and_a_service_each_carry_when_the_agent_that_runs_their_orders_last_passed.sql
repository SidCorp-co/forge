-- ISS-2417: an order on a shared machine is run by the agent of the project responsible for the
-- machine, or by the agent of the service's own project. `servers.agent_seen_at` is stamped by any
-- project's agent that reaches the machine, so it cannot say which of the two is live. The machine
-- carries when its responsible project's agent last passed, and each service when its own project's
-- agent did. The machine's stamp and its responsible project's services start from its last pass,
-- so an order placed as this deploys is not refused before that agent passes again; the guess lapses
-- with the 30-minute hold. Another project's service starts null: were it guessed live, the machine's
-- agent would leave that service's orders for an agent that may not exist (sidchat-stg's case).
-- A minute timer now reaps every project's approved and running orders, so it reads them by index.
--
-- ROLLBACK: ALTER TABLE "servers" DROP COLUMN "holder_seen_at"; ALTER TABLE "server_services" DROP COLUMN "agent_seen_at"; DROP INDEX "server_commands_open_idx";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN IF NOT EXISTS "holder_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_services" ADD COLUMN IF NOT EXISTS "agent_seen_at" timestamp with time zone;--> statement-breakpoint
UPDATE "servers" SET "holder_seen_at" = "agent_seen_at" WHERE "holder_seen_at" IS NULL AND "agent_seen_at" IS NOT NULL;--> statement-breakpoint
UPDATE "server_services" ss SET "agent_seen_at" = s."agent_seen_at" FROM "servers" s WHERE ss."server_id" = s."id" AND ss."project_id" = s."project_id" AND ss."agent_seen_at" IS NULL AND s."agent_seen_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "server_commands_open_idx" ON "server_commands" ("state") WHERE state IN ('approved', 'running');
