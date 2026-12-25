-- `GET /api/projects/health` took each project's newest run write with `max(updated_at)` over its
-- `pipeline_runs`, which read every run the project holds and their wide metadata: 11,063 buffers for
-- 44 thousand planted runs, on a page that waits on it (ISS-2304). The read now asks each project's
-- newest write one index entry deep, through this index.
--
-- ROLLBACK: DROP INDEX IF EXISTS "pipeline_runs_project_updated_idx";
CREATE INDEX IF NOT EXISTS "pipeline_runs_project_updated_idx" ON "pipeline_runs" USING btree ("project_id", "updated_at");
