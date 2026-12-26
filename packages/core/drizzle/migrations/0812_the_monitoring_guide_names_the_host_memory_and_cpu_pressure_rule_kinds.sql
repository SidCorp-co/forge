-- FB-1535 (ISS-2284): a monitoring binding takes two host rule kinds, `memory_available_below` and
-- `cpu_pressure_above`, rendered by core like `disk_free_below`. The served monitoring guide's list of
-- rule kinds names them; the line is changed only while it still reads as 0768 seeded it, so a text an
-- administrator has since written stays theirs.
--
-- ROLLBACK: write the earlier line back through PUT /api/admin/teaching/guide-monitoring; 0768 holds it.
-- The `when` is the `Next free:` of `node scripts/check-migration-order.mjs` at the time of writing; re-derive it at rebase.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "teaching_snapshots" AS t
SET "entries" = jsonb_set(
      jsonb_set(t."entries", '{guide-monitoring,body}', to_jsonb(replace(
        t."entries" #>> '{guide-monitoring,body}',
        '`disk_free_below` (node_exporter, 0..1),',
        '`disk_free_below` (node_exporter, 0..1), `memory_available_below` (node_exporter''s available over total memory, 0..1), `cpu_pressure_above` (node_exporter''s rate of CPU pressure waiting seconds, 0..1),'))),
      '{guide-monitoring,version}',
      to_jsonb(coalesce((t."entries" #>> '{guide-monitoring,version}')::int, 1) + 1))
WHERE t."org_id" IS NULL AND t."project_id" IS NULL AND t."state" = 'active'
  AND strpos(t."entries" #>> '{guide-monitoring,body}', '`disk_free_below` (node_exporter, 0..1),') > 0
  AND strpos(t."entries" #>> '{guide-monitoring,body}', 'memory_available_below') = 0;
