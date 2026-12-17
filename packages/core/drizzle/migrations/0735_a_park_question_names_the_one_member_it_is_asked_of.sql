-- ISS-1863 (FB-1160): a park's question owed by one person says whom. Null keeps every project writer
-- as the one who may answer, as before; no row is rewritten.
-- ROLLBACK: ALTER TABLE "agent_questions" DROP COLUMN "asked_of_user_id";
ALTER TABLE "agent_questions" ADD COLUMN IF NOT EXISTS "asked_of_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL;
