-- ISS-2093 c15: a forge-beta issue's description edited after its port reaches its dev item, once per text.
-- beta_port_copies takes a third kind, `description`, whose beta_row_id is the beta issue id and a digest
-- of the text; the unique index on (kind, beta_row_id) keeps the next fire from copying it again.
--
-- ROLLBACK: DELETE FROM "beta_port_copies" WHERE "kind" = 'description'; then restore the check to
-- ('comment', 'attachment'). The next fire after a re-apply compares each pair's text with its dev item again.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "beta_port_copies" DROP CONSTRAINT IF EXISTS "beta_port_copies_kind_chk";--> statement-breakpoint
ALTER TABLE "beta_port_copies" ADD CONSTRAINT "beta_port_copies_kind_chk" CHECK ("kind" IN ('comment', 'attachment', 'description'));
