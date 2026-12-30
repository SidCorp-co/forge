-- What an agent reads back when it promises a later day and names nothing that blocks or waits (REQ-130
-- BC-7, ISS-2042) is a taught text, written in knowledge and changed with no core release (REQ-140 BC-1,
-- ISS-2286 c19): `support/promise-flag.ts` reads it under `promise-later-day-flag`, filling {day} and
-- {issueClause}. It is added only where the platform's set does not hold the slug yet.
--
-- ROLLBACK: delete the `promise-later-day-flag` key from the active platform set; the text is in git at
-- `support/promise-flag.ts:promiseFlagOf` before ISS-2286.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "teaching_snapshots" AS t
SET "entries" = t."entries" || seed.entries
FROM (SELECT $teaching_seed${"promise-later-day-flag": {"slug": "promise-later-day-flag", "title": "A promise for a later day that names nothing it waits on", "body": "You promised {day}, a later day, and named nothing that blocks or waits{issueClause}: the owner was told. A promised time comes from the queue: work nothing blocks is promised for today with its next concrete step. If something does hold it, say what in waitsOn (PATCH the ask); otherwise move the due to today.", "version": 1, "doors": [], "locked": false}}$teaching_seed$::jsonb AS entries) AS seed
WHERE t."org_id" IS NULL AND t."project_id" IS NULL AND t."state" = 'active'
  AND NOT (t."entries" ? 'promise-later-day-flag');
