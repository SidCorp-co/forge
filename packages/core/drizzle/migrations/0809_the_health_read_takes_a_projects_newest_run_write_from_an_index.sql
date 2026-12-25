-- `GET /api/projects/health` took each project's newest run write with `max(updated_at)` over its
-- `pipeline_runs`, which read every run the project holds and their wide metadata: 11,063 buffers for
-- 44 thousand planted runs, on a page that waits on it (ISS-2304). The read now asks each project's
-- newest write one index entry deep, through this index.
--
--
-- The newest run of an issue (`runs/read.ts:latestRunOfEach`, read by runs/standing, Needs you and
-- the standings) weighs the runs that carry a run group, found by `metadata ? 'runGroup'` over every
-- run of the project: 5,011 buffers for 20 thousand planted runs, 12.9 to 23.9 thousand for 44 thousand.
-- The partial index holds only the runs that carry one.
--
-- ROLLBACK: DROP INDEX IF EXISTS "pipeline_runs_project_updated_idx"; DROP INDEX IF EXISTS "pipeline_runs_run_group_idx";
CREATE INDEX IF NOT EXISTS "pipeline_runs_project_updated_idx" ON "pipeline_runs" USING btree ("project_id", "updated_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pipeline_runs_run_group_idx" ON "pipeline_runs" USING btree ("project_id") WHERE "metadata" ? 'runGroup';
