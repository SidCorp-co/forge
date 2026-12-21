-- FB-1224 (ISS-1985): a room decision may stand on the question it answers alone, where that question
-- stands on no issue, feedback or requirement (a project rule's ask of a person). A decision with no item
-- must name its question.
--
-- ROLLBACK: DELETE FROM "support_room_decisions" WHERE num_nonnulls("feedback_id", "issue_id", "requirement_id") = 0;
-- ALTER TABLE "support_room_decisions" DROP CONSTRAINT "support_room_decisions_one_item_chk";
-- ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_one_item_chk" CHECK (num_nonnulls("feedback_id", "issue_id", "requirement_id") = 1);

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_room_decisions" DROP CONSTRAINT "support_room_decisions_one_item_chk";--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_one_item_chk" CHECK (num_nonnulls("feedback_id", "issue_id", "requirement_id") = 1 OR (num_nonnulls("feedback_id", "issue_id", "requirement_id") = 0 AND "question_id" IS NOT NULL));
