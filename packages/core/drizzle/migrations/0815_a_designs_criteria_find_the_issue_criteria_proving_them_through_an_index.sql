-- ISS-2304 r11: a design's health reads, for each criterion step it traces, the newest verdict of
-- the issue criteria proving that requirement criterion (`workflows/health-inputs.ts:criteriaOf`).
-- Nothing indexed `issue_criteria.requirement_criterion_id`, so that subquery read every issue
-- criterion once per traced step: 3.0 to 3.4 s of every attention read on forge-dev (statement
-- 439d7068, 0.4.0-dev.1159). This index answers each one from the criteria proving it.
--
-- ROLLBACK: DROP INDEX IF EXISTS "issue_criteria_requirement_criterion_idx";
-- The `when` is the `Next free:` of `node scripts/check-migration-order.mjs` at the time of writing; re-derive it at rebase.
CREATE INDEX IF NOT EXISTS "issue_criteria_requirement_criterion_idx" ON "issue_criteria" USING btree ("requirement_criterion_id") WHERE "retired_at" IS NULL AND "requirement_criterion_id" IS NOT NULL;
