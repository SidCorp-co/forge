-- ISS-2035 (REQ-141, through REQ-140 BC-1): which resource is which tier, and what each tier allows,
-- leaves the policy document (`tiers`), where an edit overwrote the one row and nothing earlier could
-- be read or put back, and becomes the `tier-policy` text of the project's teaching snapshots, whose
-- edits are candidates validated, activated in one step and rolled back in one call.
--
-- A project holding `tiers` gets a new active snapshot: the texts its active one holds, plus the
-- policy; the set it replaces is superseded and named as the previous one. A project without `tiers`
-- is untouched and reads the starting policy, as before. Idempotent: once `tiers` is off a document
-- there is nothing left to move.
--
-- ROLLBACK: UPDATE project_policies p SET document = jsonb_set(p.document, '{tiers}', (t.entries->'tier-policy'->>'body')::jsonb) FROM teaching_snapshots t WHERE t.project_id = p.project_id AND t.state = 'active' AND t.entries ? 'tier-policy';

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
INSERT INTO "teaching_snapshots" ("org_id", "project_id", "state", "entries", "base_id", "previous_id", "reason", "created_by")
SELECT pr."org_id", pr."id", 'candidate',
  coalesce(held."entries", '{}'::jsonb) || jsonb_build_object('tier-policy', jsonb_build_object(
    'slug', 'tier-policy',
    'title', 'Tier policy',
    'body', jsonb_pretty(po."document" -> 'tiers'),
    'version', 1,
    'doors', '[]'::jsonb,
    'locked', false
  )),
  held."id", held."id", 'migration 0766: the tier policy moves out of the policy document', po."updated_by"
FROM "project_policies" po
JOIN "projects" pr ON pr."id" = po."project_id"
LEFT JOIN "teaching_snapshots" held ON held."project_id" = pr."id" AND held."state" = 'active'
WHERE po."document" ? 'tiers';--> statement-breakpoint
UPDATE "teaching_snapshots" old SET "state" = 'superseded'
FROM "teaching_snapshots" new
WHERE new."previous_id" = old."id" AND old."state" = 'active' AND new."state" = 'candidate'
  AND new."reason" = 'migration 0766: the tier policy moves out of the policy document';--> statement-breakpoint
UPDATE "teaching_snapshots" SET "state" = 'active', "activated_at" = now(), "activated_by" = "created_by"
WHERE "state" = 'candidate' AND "reason" = 'migration 0766: the tier policy moves out of the policy document';--> statement-breakpoint
UPDATE "project_policies" SET "document" = "document" - 'tiers', "revision" = "revision" + 1
WHERE "document" ? 'tiers';
