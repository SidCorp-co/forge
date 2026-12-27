-- ISS-1603 c7 (ISS-2282 c44): a case's log takes an `overtaken` entry, the only kind carrying evidence.
--
-- ROLLBACK: ALTER TABLE "case_messages" DROP CONSTRAINT "case_messages_evidence_chk", DROP COLUMN "evidence"; then restore case_messages_move_chk without 'overtaken' (refused while such an entry stands).
-- The `when` is the `Next free:` of `node scripts/check-migration-order.mjs` at the time of writing; re-derive it at rebase.
ALTER TABLE "case_messages" ADD COLUMN "evidence" text;
--> statement-breakpoint
ALTER TABLE "case_messages" DROP CONSTRAINT "case_messages_move_chk";
--> statement-breakpoint
ALTER TABLE "case_messages" ADD CONSTRAINT "case_messages_move_chk" CHECK ("case_messages"."move" IN ('say', 'wait', 'resolve', 'overtaken'));
--> statement-breakpoint
ALTER TABLE "case_messages" ADD CONSTRAINT "case_messages_evidence_chk" CHECK (("case_messages"."move" = 'overtaken') = ("case_messages"."evidence" IS NOT NULL));
