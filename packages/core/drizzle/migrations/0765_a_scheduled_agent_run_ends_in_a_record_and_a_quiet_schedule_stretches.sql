-- ISS-2047 (REQ-139): a scheduled agent run is woken by a change a script read and ends in a four-line
-- record, and a schedule whose runs keep taking no action stretches its interval or ends.
--
-- schedule_runs: `run_record` is the record the run posted (delta, conclusion, action, next; the shape
-- is held by `scheduleRunRecordSchema`, the table holds only that it is an object); `record_flagged_at`
-- is when the schedule's owner was told a settled agent run left none; `judged_at` is when the sweep
-- counted the settled run toward its schedule's no-action streak. The reason `no-change` joins the
-- skip reasons: a gated fire whose read found nothing started no session.
-- schedules: `interval_factor` is how many cron slots one run now spans (1 = as written), `adjusted_at`
-- and `adjusted_note` say when core last stretched or ended the schedule and why. A person's save of
-- the cron resets the factor to 1. A `prompt` schedule may now carry a script (its gate) with ops and
-- state, as a script schedule does.
--
-- ROLLBACK: ALTER TABLE schedule_runs DROP CONSTRAINT IF EXISTS schedule_runs_run_record_chk; ALTER TABLE schedule_runs DROP COLUMN IF EXISTS run_record, DROP COLUMN IF EXISTS record_flagged_at, DROP COLUMN IF EXISTS judged_at; DROP INDEX IF EXISTS schedule_runs_unjudged_idx; ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_interval_factor_chk; ALTER TABLE schedules DROP COLUMN IF EXISTS interval_factor, DROP COLUMN IF EXISTS adjusted_at, DROP COLUMN IF EXISTS adjusted_note; then re-add schedule_runs_reason_chk without 'no-change' (no row may read it) and schedules_script_doors_chk with kind = 'script' alone (no prompt schedule may hold ops or script_state).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "run_record" jsonb;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "record_flagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "judged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_run_record_chk" CHECK ("schedule_runs"."run_record" IS NULL OR jsonb_typeof("schedule_runs"."run_record") = 'object');--> statement-breakpoint
-- the runs already settled are not counted toward a streak nor flagged: only runs after this one are
UPDATE "schedule_runs" SET "judged_at" = now(), "record_flagged_at" = now() WHERE "status" <> 'running';--> statement-breakpoint
CREATE INDEX "schedule_runs_unjudged_idx" ON "schedule_runs" USING btree ("created_at") WHERE judged_at IS NULL AND session_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_runs" DROP CONSTRAINT "schedule_runs_reason_chk";--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_reason_chk" CHECK (("schedule_runs"."status" = 'skipped') = ("schedule_runs"."reason" IS NOT NULL) AND ("schedule_runs"."reason" IS NULL OR "schedule_runs"."reason" IN ('no-device', 'project-not-found', 'nothing-to-do', 'gate-refused', 'no-change')));--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "interval_factor" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "adjusted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "adjusted_note" text;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_interval_factor_chk" CHECK ("interval_factor" >= 1 AND "interval_factor" <= 8);--> statement-breakpoint
ALTER TABLE "schedules" DROP CONSTRAINT "schedules_script_doors_chk";--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_script_doors_chk" CHECK (("ops" IS NULL OR ("kind" IN ('script', 'prompt') AND jsonb_typeof("ops") = 'object')) AND ("script_state" IS NULL OR ("kind" IN ('script', 'prompt') AND jsonb_typeof("script_state") = 'object' AND octet_length("script_state"::text) <= 16384)));
