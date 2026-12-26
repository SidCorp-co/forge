-- ISS-2284 c71: the direct dispatch guide says how a new master session frees a run an earlier
-- (ended or replaced) session of the same project left: it closes it itself, and a builder still
-- writing under it is named first. Changed only while the anchor still reads as 0774 seeded it.
--
-- ROLLBACK: write the earlier text back through PUT /api/admin/teaching/guide-dispatch-direct; 0774 holds it.
-- The `when` is the `Next free:` of `node scripts/check-migration-order.mjs` at the time of writing; re-derive it at rebase.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "teaching_snapshots" AS t
SET "entries" = jsonb_set(
      jsonb_set(t."entries", '{guide-dispatch-direct,body}', to_jsonb(replace(
        t."entries" #>> '{guide-dispatch-direct,body}',
        'declare again once you need it. ',
        'declare again once you need it. A run an earlier session of this project declared (the session ended, or the box replaced it while its old process lives) is yours to close: `forge-runner run close <run id> --reason <why>` frees its issues at once, and a declare over them names that run. Where its builder is still writing, the close refuses naming the builder first; wait for its turn to end, or close with `--cut-off` to end it anyway. '))),
      '{guide-dispatch-direct,version}',
      to_jsonb(coalesce((t."entries" #>> '{guide-dispatch-direct,version}')::int, 1) + 1))
WHERE t."org_id" IS NULL AND t."project_id" IS NULL AND t."state" = 'active'
  AND strpos(t."entries" #>> '{guide-dispatch-direct,body}', 'declare again once you need it. ') > 0
  AND strpos(t."entries" #>> '{guide-dispatch-direct,body}', 'A run an earlier session of this project declared') = 0;
