-- ISS-2052 (REQ-143 BC-10): `basis` on a decision says who made the choice: `stated` (the person decided,
-- every row written before) or `precedent` / `assumption` (the agent decided for the person on a precedent
-- or an assumption). A person replacing an agent-made decision is a person-reversal, which the shadow
-- report counts. Additive: existing rows read `stated`, untouched.
--
-- ROLLBACK: ALTER TABLE "conversation_decisions" DROP CONSTRAINT IF EXISTS "conversation_decisions_basis_chk";
-- ALTER TABLE "conversation_decisions" DROP COLUMN IF EXISTS "basis";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD COLUMN IF NOT EXISTS "basis" text DEFAULT 'stated' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_decisions" DROP CONSTRAINT IF EXISTS "conversation_decisions_basis_chk";--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_basis_chk" CHECK ("basis" IN ('stated', 'precedent', 'assumption'));
