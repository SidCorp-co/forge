-- ISS-2047 (REQ-139 BC-2): every fire that starts an agent session owes a run record, the cleanup
-- window's included. `record_flagged_at` reads from here on as "owed a record and left none", which the
-- no-action streak counts and the fire's page shows, so it holds only for a run whose owner was told.
--
-- Migration 0765 stamped it on every run settled before records existed, which owed none: those are
-- cleared, and each run flagged since keeps its stamp, found by the notice it raised. A run of any other
-- kind than `prompt` settled before this one was never told of a record: it is marked judged, unflagged.
--
-- ROLLBACK: UPDATE schedule_runs SET record_flagged_at = judged_at WHERE judged_at IS NOT NULL AND run_record IS NULL;
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "schedule_runs" r SET "record_flagged_at" = NULL
 WHERE r."record_flagged_at" IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM "notifications" n WHERE n."schedule_run_id" = r."id" AND n."type" = 'schedule_report' AND n."title" LIKE '%ended with no run record');--> statement-breakpoint
UPDATE "schedule_runs" r SET "judged_at" = now()
  FROM "schedules" s
 WHERE s."id" = r."schedule_id" AND s."kind" <> 'prompt' AND r."status" <> 'running' AND r."judged_at" IS NULL;
