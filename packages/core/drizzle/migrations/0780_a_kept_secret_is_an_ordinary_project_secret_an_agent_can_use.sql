-- ISS-2125 (owner chuongld, 2026-12-23, msg vr2LoQAPgQ1KEeyLn: not masking means the secrets are FOR
-- USE, not deleted). ISS-2119 removed the door the `kept` scope was read through, so every
-- `project_secrets` row of scope `kept` (a credential a person handed over in a room, ISS-1372) is
-- unreadable by anything. Each becomes an ordinary project secret an agent uses now:
--   * scope `kept` -> `room`: an ordinary scope no door reserves (`var` and `owner-acts` are the
--     reserved ones), named for where the value came from; the name is kept, the value untouched;
--   * declared in the project document's `actingSecrets` with readers master and runs, which is the
--     one thing the acting door reads a secret by, so no approval hold or expiry stays on it;
--   * the credential audit (`project_variable_events`) gets an `approved` row on the old ref saying
--     so, because its earlier `created` row may still say pending; no audit row is deleted.
-- No row is deleted. A project that already holds `room/<name>`, holds no config document, or would
-- pass 50 acting secrets aborts the deploy naming it: nothing is overwritten or left unusable.
-- A NOTICE per project names how many moved.
--
-- ROLLBACK: UPDATE project_secrets s SET scope = 'kept' FROM project_variable_events e
--   WHERE e.detail ->> 'by' = 'migration-0780' AND e.project_id = s.project_id AND s.scope = 'room'
--     AND e.detail ->> 'movedTo' = 'secret://room/' || s.name;
--   the declarations stay in the document, harmlessly.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
DO $migration$
DECLARE
  r record;
  moved integer;
BEGIN
  FOR r IN
    SELECT k.project_id, k.name FROM project_secrets k
      JOIN project_secrets o ON o.project_id = k.project_id AND o.scope = 'room' AND o.name = k.name
     WHERE k.scope = 'kept'
  LOOP
    RAISE EXCEPTION 'ISS-2125: project % holds secret://room/% already, so secret://kept/% cannot move onto it; rename one and deploy again. Nothing was changed.', r.project_id, r.name, r.name;
  END LOOP;

  FOR r IN
    SELECT DISTINCT k.project_id FROM project_secrets k
      LEFT JOIN project_config_documents d ON d.project_id = k.project_id
     WHERE k.scope = 'kept' AND d.project_id IS NULL
  LOOP
    RAISE EXCEPTION 'ISS-2125: project % holds kept secrets and no config document, and the acting door reads a secret only where the document declares it; write the project document and deploy again. Nothing was changed.', r.project_id;
  END LOOP;

  FOR r IN
    SELECT d.project_id,
           jsonb_array_length(coalesce(d.document -> 'actingSecrets', '[]'::jsonb))
             + count(*) FILTER (WHERE NOT EXISTS (
                 SELECT 1 FROM jsonb_array_elements(coalesce(d.document -> 'actingSecrets', '[]'::jsonb)) a
                  WHERE a ->> 'secret' = 'secret://room/' || k.name)) AS total
      FROM project_secrets k JOIN project_config_documents d ON d.project_id = k.project_id
     WHERE k.scope = 'kept'
     GROUP BY d.project_id, d.document
    HAVING jsonb_array_length(coalesce(d.document -> 'actingSecrets', '[]'::jsonb))
             + count(*) FILTER (WHERE NOT EXISTS (
                 SELECT 1 FROM jsonb_array_elements(coalesce(d.document -> 'actingSecrets', '[]'::jsonb)) a
                  WHERE a ->> 'secret' = 'secret://room/' || k.name)) > 50
  LOOP
    RAISE EXCEPTION 'ISS-2125: project % would declare % acting secrets, over the 50 its document holds; discard some kept secrets and deploy again. Nothing was changed.', r.project_id, r.total;
  END LOOP;

  FOR r IN SELECT DISTINCT project_id FROM project_secrets WHERE scope = 'kept' ORDER BY project_id LOOP
    INSERT INTO project_variable_events (project_id, act, key, agency, detail)
    SELECT k.project_id, 'approved', 'secret://kept/' || k.name, NULL,
           jsonb_build_object('secret', true, 'by', 'migration-0780', 'movedTo', 'secret://room/' || k.name,
                              'kept', jsonb_build_object('name', k.name, 'decision', 'approve'))
      FROM project_secrets k WHERE k.project_id = r.project_id AND k.scope = 'kept';

    UPDATE project_config_documents d
       SET document = jsonb_set(
             d.document, '{actingSecrets}',
             coalesce(d.document -> 'actingSecrets', '[]'::jsonb) || coalesce((
               SELECT jsonb_agg(jsonb_build_object('secret', 'secret://room/' || k.name,
                                                   'readers', jsonb_build_array('master', 'runs')) ORDER BY k.name)
                 FROM project_secrets k
                WHERE k.project_id = d.project_id AND k.scope = 'kept'
                  AND NOT EXISTS (
                    SELECT 1 FROM jsonb_array_elements(coalesce(d.document -> 'actingSecrets', '[]'::jsonb)) a
                     WHERE a ->> 'secret' = 'secret://room/' || k.name)), '[]'::jsonb)),
           revision = d.revision + 1,
           updated_at = now()
     WHERE d.project_id = r.project_id;

    UPDATE project_secrets SET scope = 'room' WHERE project_id = r.project_id AND scope = 'kept';
    GET DIAGNOSTICS moved = ROW_COUNT;
    RAISE NOTICE 'ISS-2125: project % moved % kept secret(s) to scope room', r.project_id, moved;
  END LOOP;
END
$migration$;
