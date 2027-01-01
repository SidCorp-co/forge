-- ISS-2411 c4: a value a room agent asked for is a state of the entry it asks for, not a row in a
-- separate store of asks joined at read time. An entry asked for and holding no value has a null
-- fingerprint and its asks in `requested`; the value FK reads the generated `value_name`, so such an
-- entry needs no `project_secrets` row. A connection's credential keeps its asks on the connection.
--
-- Every ask of the last week (the week an ask lives, waiting or told) moves onto its entry, grouped by
-- slot, a told one keeping its fill; a variable or named secret not held yet gets a requested entry
-- where an ask still waits on it. An ask past the week goes with the table, counted, as does a told
-- ask whose slot holds no entry any more and an ask for a connection that is gone. A testing ask
-- naming no secret://<scope>/<name>, or a variable ask naming no key, aborts the deploy, naming the row.
--
-- ROLLBACK: none by hand; the asks live on their entries from here.
-- The `when` is taken from `node scripts/check-migration-order.mjs`; re-derive it at rebase.
ALTER TABLE "project_variables" ALTER COLUMN "fingerprint" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "project_variables" ADD COLUMN IF NOT EXISTS "requested" jsonb;--> statement-breakpoint
ALTER TABLE "project_variables" ADD COLUMN IF NOT EXISTS "value_name" text GENERATED ALWAYS AS (CASE WHEN fingerprint IS NOT NULL THEN secret_name END) STORED;--> statement-breakpoint
ALTER TABLE "project_variables" DROP CONSTRAINT IF EXISTS "project_variables_value_fk";--> statement-breakpoint
ALTER TABLE "project_variables" ADD CONSTRAINT "project_variables_value_fk" FOREIGN KEY ("project_id", "secret_scope", "value_name") REFERENCES "project_secrets"("project_id", "scope", "name");--> statement-breakpoint
ALTER TABLE "project_variables" DROP CONSTRAINT IF EXISTS "project_variables_requested_chk";--> statement-breakpoint
ALTER TABLE "project_variables" ADD CONSTRAINT "project_variables_requested_chk" CHECK ("fingerprint" IS NOT NULL OR "requested" IS NOT NULL);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_variables_requested_idx" ON "project_variables" USING gin ("requested") WHERE requested IS NOT NULL;--> statement-breakpoint
ALTER TABLE "integration_connections" ADD COLUMN IF NOT EXISTS "requested" jsonb;--> statement-breakpoint
DO $$
DECLARE
  total int; waiting int; told int; stale int; unplaced int;
  carried int; entries int; made int; connections int; bad record;
BEGIN
  IF to_regclass('public.support_secret_asks') IS NULL THEN
    RETURN;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE created_at < now() - interval '7 days')
    INTO total, stale
    FROM support_secret_asks;

  CREATE TEMP TABLE week_ask ON COMMIT DROP AS
  SELECT a.*,
         CASE a.kind WHEN 'variable' THEN a.slot ->> 'key' WHEN 'testing' THEN a.slot ->> 'ref' END AS entry_key,
         CASE WHEN a.kind = 'variable' THEN a.slot ->> 'environment' END AS entry_env,
         jsonb_build_object(
           'id', a.id, 'projectId', a.project_id, 'roomId', a.room_id, 'thread', a.thread,
           'askedByProjectId', a.asked_by_project_id, 'askedFor', a.asked_for, 'link', a.link,
           'why', a.why, 'shape', a.shape, 'example', a.example,
           'at', to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'write', CASE WHEN a.write_hash IS NULL THEN NULL ELSE jsonb_build_object(
             'hash', a.write_hash,
             'expiresAt', to_char(a.write_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'usedAt', to_char(a.write_used_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'usedFrom', a.write_used_from) END,
           'filled', CASE WHEN a.filled_at IS NULL THEN NULL ELSE jsonb_build_object(
             'at', to_char(a.filled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'fingerprint', a.filled_fingerprint, 'via', a.filled_via, 'by', a.filled_by) END
         ) AS ask
    FROM support_secret_asks a
   WHERE a.created_at >= now() - interval '7 days';
  SELECT count(*) FILTER (WHERE filled_at IS NULL), count(*) FILTER (WHERE filled_at IS NOT NULL)
    INTO waiting, told FROM week_ask;

  SELECT id, slot INTO bad FROM week_ask
   WHERE kind = 'testing' AND coalesce(entry_key, '') !~ '^secret://[a-z][a-z0-9-]{0,62}/[a-z][a-z0-9-]{0,62}$'
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ISS-2411: secret ask % names % as its testing credential, which is no secret://<scope>/<name>; no entry can hold its request', bad.id, bad.slot;
  END IF;
  SELECT id, slot INTO bad FROM week_ask
   WHERE kind = 'variable' AND coalesce(entry_key, '') !~ '^[A-Za-z_][A-Za-z0-9_]{0,254}$'
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ISS-2411: secret ask % names % as its variable, which is no variable key; no entry can hold its request', bad.id, bad.slot;
  END IF;

  CREATE TEMP TABLE slot_request ON COMMIT DROP AS
  SELECT o.slot_key, o.kind, o.project_id, o.entry_key, o.entry_env,
         (array_agg(o.slot ORDER BY o.created_at DESC))[1] AS slot,
         jsonb_agg(o.ask ORDER BY o.created_at) AS asks,
         bool_or(o.filled_at IS NULL) AS waits
    FROM week_ask o
   GROUP BY o.slot_key, o.kind, o.project_id, o.entry_key, o.entry_env;

  INSERT INTO project_variables (id, project_id, key, environment, secret, protected, secret_scope, secret_name, fingerprint, requested)
  SELECT r.id, r.project_id, r.entry_key, r.entry_env, true, false,
         CASE WHEN r.kind = 'testing' THEN split_part(substr(r.entry_key, 10), '/', 1) ELSE 'var' END,
         CASE WHEN r.kind = 'testing' THEN split_part(substr(r.entry_key, 10), '/', 2) ELSE 'v-' || replace(r.id::text, '-', '') END,
         NULL, '{}'::jsonb
    FROM (SELECT s.*, gen_random_uuid() AS id FROM slot_request s) r
   WHERE r.kind IN ('variable', 'testing') AND r.waits
     AND NOT EXISTS (
       SELECT 1 FROM project_variables v
        WHERE v.project_id = r.project_id AND v.key = r.entry_key
          AND coalesce(v.environment, '') = coalesce(r.entry_env, ''));
  GET DIAGNOSTICS made = ROW_COUNT;

  UPDATE project_variables v
     SET requested = jsonb_build_object('kind', r.kind, 'slot', r.slot, 'slotKey', r.slot_key, 'asks', r.asks)
    FROM slot_request r
   WHERE r.kind IN ('variable', 'testing')
     AND v.project_id = r.project_id AND v.key = r.entry_key
     AND coalesce(v.environment, '') = coalesce(r.entry_env, '');

  UPDATE integration_connections c
     SET requested = jsonb_build_object('kind', r.kind, 'slot', r.slot, 'slotKey', r.slot_key, 'asks', r.asks)
    FROM slot_request r
   WHERE r.kind = 'integration' AND c.id::text = r.slot ->> 'connection';

  SELECT count(*), coalesce(sum(jsonb_array_length(requested -> 'asks')), 0)
    INTO entries, carried FROM project_variables WHERE requested IS NOT NULL;
  SELECT count(*), carried + coalesce(sum(jsonb_array_length(requested -> 'asks')), 0)
    INTO connections, carried FROM integration_connections WHERE requested IS NOT NULL;
  unplaced := waiting + told - carried;

  RAISE NOTICE 'ISS-2411 secret asks before: % (% waiting and % told in the week, % past it); after: % asks on % entries (% made requested) and % connections, % whose slot is gone',
    total, waiting, told, stale, carried, entries, made, connections, unplaced;
  IF EXISTS (
    SELECT 1 FROM week_ask o
     WHERE o.filled_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM project_variables v WHERE v.requested @> jsonb_build_object('asks', jsonb_build_array(jsonb_build_object('id', o.id))))
       AND NOT EXISTS (SELECT 1 FROM integration_connections c WHERE c.requested @> jsonb_build_object('asks', jsonb_build_array(jsonb_build_object('id', o.id))))
       AND (o.kind <> 'integration' OR EXISTS (SELECT 1 FROM integration_connections c WHERE c.id::text = o.slot ->> 'connection'))
  ) THEN
    RAISE EXCEPTION 'ISS-2411: a waiting secret ask whose slot still stands was not carried onto it';
  END IF;
  DROP TABLE support_secret_asks;
END $$;
