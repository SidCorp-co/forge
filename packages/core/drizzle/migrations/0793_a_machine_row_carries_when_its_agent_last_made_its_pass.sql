-- ISS-1225 criterion 7: a machine's row carries when its infra agent last made its pass, so a watch
-- reads a stale agent from a quiet one instead of guessing from `holder`. Nullable: a machine whose
-- agent has not passed since this lands reads null, which is the truth, not a default.
--
-- ROLLBACK: ALTER TABLE "servers" DROP COLUMN "agent_seen_at";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "agent_seen_at" timestamp with time zone;
