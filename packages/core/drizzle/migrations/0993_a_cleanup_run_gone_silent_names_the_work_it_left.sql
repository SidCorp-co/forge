-- ISS-2284 c129 (FB-1894): a cleanup run that stopped heartbeating left a finished commit on a branch
-- nobody was told of. The box that ran a fire's session says what its worktrees hold once its process
-- ends, and the fire keeps it, so the window's last run names the branch and commit.
--
-- ROLLBACK: ALTER TABLE "schedule_runs" DROP COLUMN "left_work";
ALTER TABLE "schedule_runs" ADD COLUMN IF NOT EXISTS "left_work" jsonb;
