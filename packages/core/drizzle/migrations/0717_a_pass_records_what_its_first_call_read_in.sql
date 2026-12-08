-- ISS-1680 (REQ-122 criterion 4). A master's fixed load is measured, not assumed: the box sends what
-- a pass's first model call read in, and the pass's cost row keeps it beside its tokens. Null where
-- the box is older than the field; no row is rewritten.
--
-- ROLLBACK: ALTER TABLE "master_pass_costs" DROP COLUMN IF EXISTS "first_call";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "master_pass_costs" ADD COLUMN IF NOT EXISTS "first_call" bigint;--> statement-breakpoint
ALTER TABLE "master_pass_costs" ADD CONSTRAINT "master_pass_costs_first_call_chk" CHECK ("first_call" IS NULL OR "first_call" >= 0);
