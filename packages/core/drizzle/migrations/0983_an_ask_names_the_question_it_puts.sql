-- An ask names the open question it puts, and a question holds one outstanding ask at a time (ISS-2400 c5).
--
-- ROLLBACK: DROP INDEX "conversation_asks_question_outstanding_uq"; ALTER TABLE "conversation_asks" DROP COLUMN "question_id";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "conversation_asks" ADD COLUMN "question_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_asks_question_outstanding_uq" ON "conversation_asks" ("question_id")
  WHERE question_id IS NOT NULL AND state IN ('reserved', 'sent');
