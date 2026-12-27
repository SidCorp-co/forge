-- ISS-2304 r12: whether a shipped release holds an issue (`issues/release-evidence.ts:releasedSql`)
-- is asked once per closed issue by the release roster (`waiting-roster.ts:waitingIssueIds`), the
-- landed waiting issues (`shipped-in.ts:landedWaitingRead`) and a requirement's release leg, and
-- each ask tested the roster of every shipped release of the project: statements bb3217aa, 50c2ac72
-- and 7a9936ca, 0.55 to 0.73 s each of an attention read on forge-dev 0.4.0-dev.1159. These answer
-- each ask from the releases naming the issue. Not partial: over a partial one the planner scanned
-- the whole index to prove its predicate.
--
-- ROLLBACK: DROP INDEX IF EXISTS "pipeline_runs_roster_issue_ids_idx", "pipeline_runs_roster_closed_idx";
-- The `when` is the `Next free:` of `node scripts/check-migration-order.mjs` at the time of writing; re-derive it at rebase.
CREATE INDEX IF NOT EXISTS "pipeline_runs_roster_issue_ids_idx" ON "pipeline_runs" USING gin (("release_roster" -> 'issueIds'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pipeline_runs_roster_closed_idx" ON "pipeline_runs" USING gin (("release_roster" -> 'rosterClosed'));
