-- A beta pair ported as Feedback follows the dev issues its triage routed to, and holds the follow where
-- a routed issue carries no signal on whether it delivers the work or only records it (ISS-1520).
--   beta_port_pairs.follow_held   the reason named on the beta issue, so each distinct reason is commented
--                                 once; null where the follow is not held.
-- No row is rewritten.
--
-- ROLLBACK: ALTER TABLE "beta_port_pairs" DROP COLUMN IF EXISTS "follow_held";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "beta_port_pairs" ADD COLUMN IF NOT EXISTS "follow_held" text;
