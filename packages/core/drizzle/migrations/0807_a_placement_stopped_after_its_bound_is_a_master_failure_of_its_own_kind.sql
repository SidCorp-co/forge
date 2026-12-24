-- ISS-2234 criterion 5: a box that stopped placing a master after its bound of failed `claude --bg`
-- starts says so on its heartbeat, and core records it as a master failure of kind
-- `placement_stopped`, beside `pane_dead`, `mcp_disconnected` and `login_expired`. Only the kind
-- check widens: no row is rewritten, dropped or defaulted, and every row that stood before reads
-- under the same check.
--
-- ROLLBACK: DELETE FROM master_failures WHERE kind = 'placement_stopped'; then restore the check to
-- the three earlier kinds.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "master_failures" DROP CONSTRAINT IF EXISTS "master_failures_kind_chk";--> statement-breakpoint
ALTER TABLE "master_failures" ADD CONSTRAINT "master_failures_kind_chk" CHECK ("kind" IN ('pane_dead', 'mcp_disconnected', 'login_expired', 'placement_stopped'));
