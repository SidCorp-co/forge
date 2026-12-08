-- ISS-1682: a release is never undone. A deploy that breaks health, smoke or Sentry within about ten
-- minutes opens an urgent hotfix and is repaired forward (`release-batch/deploy-break-hotfix.ts`), so
-- the project document's `rollback.strategy` decided nothing. From this change a write naming
-- `rollback` is refused ROLLBACK_RETIRED (`project-config/documents.ts`); this strips every stored
-- one, so no stored document fails to read for a key the schema no longer defines.
--
-- WHAT CHANGES. Each project document holding a top-level `rollback` loses that key, as a revision
-- Forge writes itself (revision + 1, `updated_by` NULL, as REQ-76 BC-13's own writes are).
--
-- WHAT IS NAMED. A RAISE NOTICE names every document changed: the project's slug and id and the
-- strategy stripped. Idempotent: a stripped document holds no `rollback`, so a second run changes
-- nothing.
--
-- NOTE: no SQL undo; the NOTICE names each strategy, and the key is refused on write.
DO $$
DECLARE
  n integer;
  listed text;
BEGIN
  CREATE TEMP TABLE retired_rollback ON COMMIT DROP AS
  SELECT d.project_id, p.slug, d.document -> 'rollback' AS rollback
    FROM project_config_documents d
    JOIN projects p ON p.id = d.project_id
   WHERE d.document ? 'rollback';

  UPDATE project_config_documents d
     SET document = d.document - 'rollback',
         revision = d.revision + 1,
         updated_by = NULL,
         updated_at = now()
    FROM retired_rollback t
   WHERE d.project_id = t.project_id;
  GET DIAGNOSTICS n = ROW_COUNT;

  SELECT string_agg(format('%s (%s): rollback %s stripped', slug, project_id, rollback::text),
                    '; ' ORDER BY slug)
    INTO listed FROM retired_rollback;
  RAISE NOTICE '0716: % project document(s) lost the retired rollback: %', n, coalesce(listed, 'none');
END
$$;
