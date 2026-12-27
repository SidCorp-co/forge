-- ISS-2282: a case log entry `withdrawn` records the raiser taking back its own wait, with why and what
-- shows it. Only that move and `overtaken` carry evidence, and only that move carries a reason.
ALTER TABLE "case_messages" ADD COLUMN "reason" text;
--> statement-breakpoint
ALTER TABLE "case_messages" DROP CONSTRAINT "case_messages_move_chk";
--> statement-breakpoint
ALTER TABLE "case_messages" ADD CONSTRAINT "case_messages_move_chk" CHECK ("case_messages"."move" IN ('say', 'wait', 'resolve', 'overtaken', 'withdrawn'));
--> statement-breakpoint
ALTER TABLE "case_messages" DROP CONSTRAINT "case_messages_evidence_chk";
--> statement-breakpoint
ALTER TABLE "case_messages" ADD CONSTRAINT "case_messages_evidence_chk" CHECK (("case_messages"."move" IN ('overtaken', 'withdrawn')) = ("case_messages"."evidence" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "case_messages" ADD CONSTRAINT "case_messages_reason_chk" CHECK (("case_messages"."move" = 'withdrawn') = ("case_messages"."reason" IS NOT NULL));
