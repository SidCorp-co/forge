-- ISS-2143 (REQ-146, owner 2026-12-24): a project's secrets and variables are one kind of value. A
-- secret was a `project_secrets` row at `<scope>/<name>` that nothing could read back; a variable is
-- a `project_variables` row whose value sits in the same `project_secrets` table under scope `var`,
-- with a reveal door and an audit. Every secret outside scope `var` becomes a SENSITIVE variable
-- (type `secret`) of its own, keyed `secret://<scope>/<name>` (the key its audit rows already carry),
-- pointing at the row that holds its value. The value bytes are not copied or touched, so the testing
-- and acting doors, which read `project_secrets` by ref, read exactly what they read before.
--
-- Fingerprint: a secret's keyed digest is the one its last audited write recorded
-- (`project_variable_events.new_fingerprint` at the same key); a secret written before audits kept
-- one has `unrecorded`, healed by the first reveal (the migration holds no vault key to compute it).
--
-- Verified inside this migration: the count and one digest over each secret's (project, scope, name,
-- md5 of its stored bytes), read before the insert from `project_secrets` and after it through the new
-- variable rows; any difference aborts the deploy naming both. A row the new constraints cannot
-- represent aborts it too, naming the constraint: nothing is dropped, skipped or defaulted.
--
-- ROLLBACK: DELETE FROM project_variables WHERE secret_scope <> 'var'; restore the two checks to
-- `"secret_scope" = 'var'` and the key regex alone; drop project_variables_value_uq.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "project_variables" DROP CONSTRAINT IF EXISTS "project_variables_key_chk";--> statement-breakpoint
ALTER TABLE "project_variables" ADD CONSTRAINT "project_variables_key_chk" CHECK ("key" ~ '^[A-Za-z_][A-Za-z0-9_]{0,254}$' OR ("secret_scope" <> 'var' AND "key" = 'secret://' || "secret_scope" || '/' || "secret_name"));--> statement-breakpoint
ALTER TABLE "project_variables" DROP CONSTRAINT IF EXISTS "project_variables_secret_scope_chk";--> statement-breakpoint
ALTER TABLE "project_variables" ADD CONSTRAINT "project_variables_secret_scope_chk" CHECK ("secret_scope" = 'var' OR ("type" = 'secret' AND "environment" IS NULL AND "protected" = false));--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "project_variables_value_uq" ON "project_variables" ("project_id", "secret_scope", "secret_name");--> statement-breakpoint
DO $$
DECLARE
  before_count bigint;
  before_digest text;
  after_count bigint;
  after_digest text;
  missing record;
BEGIN
  SELECT count(*), coalesce(md5(string_agg(s.project_id::text || '/' || s.scope || '/' || s.name || ':' || md5(s.value_enc), ',' ORDER BY s.project_id, s.scope, s.name)), '')
    INTO before_count, before_digest
    FROM project_secrets s WHERE s.scope <> 'var';

  INSERT INTO project_variables (id, project_id, key, environment, type, protected, secret_scope, secret_name, fingerprint)
  SELECT gen_random_uuid(), s.project_id, 'secret://' || s.scope || '/' || s.name, NULL, 'secret', false, s.scope, s.name,
         coalesce((SELECT e.new_fingerprint FROM project_variable_events e
                    WHERE e.project_id = s.project_id AND e.key = 'secret://' || s.scope || '/' || s.name AND e.new_fingerprint IS NOT NULL
                    ORDER BY e.at DESC, e.id DESC LIMIT 1), 'unrecorded')
    FROM project_secrets s
   WHERE s.scope <> 'var'
     AND NOT EXISTS (SELECT 1 FROM project_variables v WHERE v.project_id = s.project_id AND v.secret_scope = s.scope AND v.secret_name = s.name);

  SELECT s.project_id, s.scope, s.name INTO missing
    FROM project_secrets s
   WHERE s.scope <> 'var'
     AND NOT EXISTS (SELECT 1 FROM project_variables v WHERE v.project_id = s.project_id AND v.secret_scope = s.scope AND v.secret_name = s.name AND v.type = 'secret' AND v.key = 'secret://' || s.scope || '/' || s.name)
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'secrets-one-model: secret %/% of project % has no sensitive variable after the move; nothing was dropped', missing.scope, missing.name, missing.project_id;
  END IF;

  SELECT count(*), coalesce(md5(string_agg(s.project_id::text || '/' || s.scope || '/' || s.name || ':' || md5(s.value_enc), ',' ORDER BY s.project_id, s.scope, s.name)), '')
    INTO after_count, after_digest
    FROM project_variables v
    JOIN project_secrets s ON s.project_id = v.project_id AND s.scope = v.secret_scope AND s.name = v.secret_name
   WHERE v.secret_scope <> 'var' AND v.type = 'secret' AND v.key = 'secret://' || v.secret_scope || '/' || v.secret_name;

  IF before_count <> after_count OR before_digest <> after_digest THEN
    RAISE EXCEPTION 'secrets-one-model: % secrets (digest %) before the move, % reachable as sensitive variables (digest %) after; the deploy is stopped', before_count, before_digest, after_count, after_digest;
  END IF;
  RAISE NOTICE 'secrets-one-model: % secrets moved, digest %', after_count, after_digest;
END $$;
