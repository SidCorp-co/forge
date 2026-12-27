-- ISS-2109 c5. A decision recorded as an assumption or on a precedent was stored with no source
-- message and no said-at, so it read as ruled on the day it was recorded; its evidence always named
-- the person's messages. ROLLBACK: restore the check to the stated basis alone.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "conversation_decisions" AS d SET "source_message_id" = s.message, "said_at" = s.at
FROM (
  SELECT DISTINCT ON (d2."id") d2."id" AS decision, m."id" AS message, m."created_at" AS at
  FROM "conversation_decisions" d2 JOIN "conversation_messages" m ON m."id" = ANY(d2."evidence")
  WHERE d2."said_at" IS NULL
  ORDER BY d2."id", m."created_at" DESC, m."id"
) AS s
WHERE d."id" = s.decision;--> statement-breakpoint
DO $said$
DECLARE orphan uuid;
BEGIN
  SELECT "id" INTO orphan FROM "conversation_decisions" WHERE "said_at" IS NULL OR "source_message_id" IS NULL LIMIT 1;
  IF orphan IS NOT NULL THEN
    RAISE EXCEPTION 'conversation_decisions %: its evidence names no held message, so it has no time it was said', orphan;
  END IF;
END $said$;--> statement-breakpoint
ALTER TABLE "conversation_decisions" DROP CONSTRAINT "conversation_decisions_said_chk";--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_said_chk" CHECK ("said_at" IS NOT NULL AND "source_message_id" IS NOT NULL);
