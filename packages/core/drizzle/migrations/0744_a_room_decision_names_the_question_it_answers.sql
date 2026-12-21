-- ISS-1985: a room decision may name the question it answers, so an answer that carries it as its `source`
-- is checked against its own question, never against another question on the same item. A decision may
-- also stand on a requirement (REQ-n), where the question it answers stands on one (FB-1210).
--
-- ROLLBACK: ALTER TABLE "support_room_decisions" DROP CONSTRAINT "support_room_decisions_one_item_chk";
-- ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_one_item_chk" CHECK (("feedback_id" IS NULL) <> ("issue_id" IS NULL));
-- ALTER TABLE "support_room_decisions" DROP COLUMN "requirement_id"; ALTER TABLE "support_room_decisions" DROP COLUMN "question_id";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD COLUMN "question_id" uuid;--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_question_id_agent_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."agent_questions"("id") ON DELETE set null ON UPDATE no action;

--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD COLUMN "requirement_id" uuid;--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_requirement_id_requirements_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_room_decisions" DROP CONSTRAINT "support_room_decisions_one_item_chk";--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_one_item_chk" CHECK (num_nonnulls("feedback_id", "issue_id", "requirement_id") = 1);
