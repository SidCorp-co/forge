-- A rejected suggestion on an item the lessons pass filed is no correction, as its decline is (ISS-2096 c32):
-- the ones already kept (FB-1728's on L-448) are set aside, so they count toward no lesson.
-- ROLLBACK: clear rejected_at on the rows whose rejected_reason is this migration's.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "corrections" AS c
SET "rejected_at" = now(),
    "rejected_reason" = 'A rejected suggestion on an item the lessons pass filed is no correction (ISS-2096 c32).'
FROM "suggestions" AS s
JOIN "feedback" AS f ON f."id" = s."feedback_id"
WHERE c."item_kind" = 'suggestion' AND c."item_id" = s."id"
  AND c."source" = 'suggestion_rejected'
  AND c."rejected_at" IS NULL
  AND f."signal_key" LIKE 'lesson-process/%';
