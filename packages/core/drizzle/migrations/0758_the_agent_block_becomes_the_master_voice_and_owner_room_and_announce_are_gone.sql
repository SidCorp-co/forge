-- ISS-2027 (REQ-140 BC-3): a room has one voice, its project's master, so a `rocketchat` binding's `agent`
-- block (a per-room channel agent, REQ-77) is retired: core refuses the key by name from now on and
-- nothing reads it. Each binding that still carries it becomes the voiced binding it stands for, on the
-- owner's ruling (msg 5rC2PUO4aA03hx9md): `agent.grants`, `readers`, `answers`, `rooms`, `limits` and
-- `checks` move onto `masterVoice` (limits and checks are config the master reads, soft policy), the
-- home project's slug is named first in `masterVoice.projects` with `agent.projects` after it, and
-- `ownerRoom`, `announce`, `product` and `persona` are DROPPED, each named in a NOTICE with its binding.
--
-- The migration never skips a binding in silence. A binding it cannot represent aborts the deploy naming
-- the row and why: an `agent` that is no object; a binding that names `support` or `operations` beside
-- it (two kinds of room); a key the voice has no place for and the ruling did not drop; `projects` that
-- is no array of slugs, or names a project `masterVoice.projects` does not; a `grants`, `readers`,
-- `answers`, `rooms`, `limits` or `checks` the binding's `masterVoice` already holds with another value;
-- a `rooms` key or a check's `rid` that is no group in `rids`. Fix that row, then deploy again. Every
-- binding that changes takes a new revision; nothing else is written. An `agent` that is JSON null is
-- only removed.
--
-- The rooms of kind `agent` (a channel agent's groups, which shared one account) become kind `support`:
-- every room but the first of its binding is given an agent account of its own, so the principal is unique
-- again for every room, and the kind check and the principal index drop the retired kind. A room keeps
-- its session until core lets it go on its next declaration, as it does for any voiced room.
--
-- ROLLBACK: none for the data. To restore the shape, copy `masterVoice.grants`, `readers`, `answers`,
-- `rooms`, `limits` and `checks` back under `agent` and `masterVoice.projects` (less the home slug)
-- under `agent.projects`; `ownerRoom`, `announce`, `product` and `persona` were dropped by the ruling.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE FUNCTION pg_temp.agent_voice_of(c jsonb, home text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  agent jsonb := c -> 'agent';
  voice jsonb := CASE WHEN jsonb_typeof(c -> 'masterVoice') = 'object' THEN c -> 'masterVoice' ELSE '{}'::jsonb END;
  slugs jsonb;
  field text;
BEGIN
  IF voice ? 'projects' THEN
    slugs := voice -> 'projects';
  ELSE
    SELECT COALESCE(jsonb_agg(s ORDER BY first_at), '[]'::jsonb) INTO slugs FROM (
      SELECT s, min(n) AS first_at FROM (
        SELECT home AS s, 0 AS n
        UNION ALL
        SELECT e.value #>> '{}', e.ordinality::int FROM jsonb_array_elements(COALESCE(agent -> 'projects', '[]'::jsonb)) WITH ORDINALITY AS e(value, ordinality)
      ) u GROUP BY s
    ) d;
  END IF;
  voice := (voice - 'projects') || jsonb_build_object('projects', slugs);
  FOREACH field IN ARRAY ARRAY['grants', 'readers', 'answers', 'rooms', 'limits', 'checks'] LOOP
    IF jsonb_typeof(agent -> field) IS NOT NULL AND jsonb_typeof(agent -> field) <> 'null' AND NOT voice ? field THEN
      voice := voice || jsonb_build_object(field, agent -> field);
    END IF;
  END LOOP;
  RETURN voice;
END
$$;--> statement-breakpoint
CREATE FUNCTION pg_temp.agent_voice_problem(c jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  agent jsonb := c -> 'agent';
  voice jsonb := c -> 'masterVoice';
  stray text;
  field text;
  rids jsonb := CASE WHEN jsonb_typeof(c -> 'rids') = 'array' THEN c -> 'rids' ELSE '[]'::jsonb END;
  bad text;
BEGIN
  IF jsonb_typeof(agent) <> 'object' THEN RETURN 'its `agent` is no object'; END IF;
  IF jsonb_typeof(c -> 'support') = 'object' OR jsonb_typeof(c -> 'operations') = 'object' THEN
    RETURN 'it names `support` or `operations` beside `agent`, and a room has one voice';
  END IF;
  SELECT string_agg(k, ', ' ORDER BY k) INTO stray
    FROM jsonb_object_keys(agent) AS k
   WHERE k NOT IN ('product', 'persona', 'readers', 'answers', 'grants', 'rooms', 'projects', 'limits', 'checks', 'ownerRoom', 'announce')
     AND jsonb_typeof(agent -> k) <> 'null';
  IF stray IS NOT NULL THEN
    RETURN format('its `agent` holds %s, which a voiced binding has no place for', stray);
  END IF;
  IF jsonb_typeof(agent -> 'projects') NOT IN ('array', 'null') AND agent ? 'projects' THEN
    RETURN 'its `agent.projects` is no array';
  END IF;
  IF jsonb_typeof(agent -> 'projects') = 'array' AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(agent -> 'projects') e WHERE jsonb_typeof(e) <> 'string') THEN
    RETURN 'its `agent.projects` holds an entry that is no project slug';
  END IF;
  IF c ? 'masterVoice' AND jsonb_typeof(voice) <> 'null' THEN
    IF jsonb_typeof(voice) <> 'object' THEN RETURN 'its `masterVoice` is no object'; END IF;
    IF jsonb_typeof(agent -> 'projects') = 'array'
       AND (jsonb_typeof(voice -> 'projects') IS DISTINCT FROM 'array' OR NOT (voice -> 'projects') @> (agent -> 'projects')) THEN
      RETURN 'its `agent.projects` names a project `masterVoice.projects` does not';
    END IF;
    FOREACH field IN ARRAY ARRAY['grants', 'readers', 'answers', 'rooms', 'limits', 'checks'] LOOP
      IF jsonb_typeof(agent -> field) IS DISTINCT FROM 'null' AND agent ? field
         AND jsonb_typeof(voice -> field) IS NOT NULL AND voice -> field <> agent -> field THEN
        RETURN format('its `agent.%s` and `masterVoice.%s` hold different values', field, field);
      END IF;
    END LOOP;
  END IF;
  IF jsonb_typeof(agent -> 'rooms') = 'object' THEN
    SELECT string_agg(k, ', ' ORDER BY k) INTO bad FROM jsonb_object_keys(agent -> 'rooms') AS k WHERE NOT rids ? k;
    IF bad IS NOT NULL THEN RETURN format('its `agent.rooms` names %s, no group in `rids`', bad); END IF;
  END IF;
  IF jsonb_typeof(agent -> 'checks') = 'array' THEN
    SELECT string_agg(e ->> 'name', ', ') INTO bad FROM jsonb_array_elements(agent -> 'checks') e WHERE NOT rids ? (e ->> 'rid');
    IF bad IS NOT NULL THEN RETURN format('its `agent.checks` %s name a group that is not in `rids`', bad); END IF;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('binding %s (project %s, label ''%s''): %s', id, project_id, label, pg_temp.agent_voice_problem(config)), '; ' ORDER BY id)
    INTO problems
    FROM integration_bindings
   WHERE provider = 'rocketchat' AND jsonb_typeof(config -> 'agent') IS NOT NULL
     AND jsonb_typeof(config -> 'agent') <> 'null'
     AND pg_temp.agent_voice_problem(config) IS NOT NULL;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'migration 0758: a binding holds an agent block that cannot become a masterVoice: %. Fix each row, then deploy again.', problems;
  END IF;
END $$;--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT b.id, b.project_id, b.label,
           (SELECT string_agg(k, ', ' ORDER BY k) FROM jsonb_object_keys(b.config -> 'agent') AS k
             WHERE k IN ('ownerRoom', 'announce', 'product', 'persona') AND jsonb_typeof(b.config -> 'agent' -> k) <> 'null') AS dropped
      FROM integration_bindings b
     WHERE b.provider = 'rocketchat' AND jsonb_typeof(b.config -> 'agent') = 'object'
  LOOP
    IF r.dropped IS NOT NULL THEN
      RAISE NOTICE 'migration 0758: binding % (project %, label ''%'') drops agent.% by the owner ruling', r.id, r.project_id, r.label, r.dropped;
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
UPDATE integration_bindings b
   SET config = (b.config - 'agent') || jsonb_build_object('masterVoice', pg_temp.agent_voice_of(b.config, p.slug)),
       revision = b.revision + 1,
       updated_at = now()
  FROM projects p
 WHERE p.id = b.project_id AND b.provider = 'rocketchat' AND jsonb_typeof(b.config -> 'agent') = 'object';--> statement-breakpoint
UPDATE integration_bindings
   SET config = config - 'agent',
       revision = revision + 1,
       updated_at = now()
 WHERE provider = 'rocketchat' AND jsonb_typeof(config -> 'agent') = 'null';--> statement-breakpoint
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY binding_id ORDER BY created_at, id) AS rn
    FROM support_rooms WHERE kind = 'agent'
), minted AS (
  SELECT id AS room_id, gen_random_uuid() AS uid FROM ranked WHERE rn > 1
), made AS (
  INSERT INTO users (id, email, kind, password_hash, email_verified_at, display_name)
  SELECT uid, 'support-' || substr(uid::text, 1, 8) || '.' || substr(md5(uid::text), 1, 12) || '@agents.forge.invalid',
         'agent', NULL, now(), 'Channel agent (Rocket.Chat)'
    FROM minted
  RETURNING id
)
UPDATE support_rooms s SET principal_user_id = m.uid FROM minted m WHERE s.id = m.room_id;--> statement-breakpoint
ALTER TABLE "support_rooms" DROP CONSTRAINT IF EXISTS "support_rooms_kind_chk";--> statement-breakpoint
UPDATE support_rooms SET kind = 'support' WHERE kind = 'agent';--> statement-breakpoint
ALTER TABLE "support_rooms" ADD CONSTRAINT "support_rooms_kind_chk" CHECK ("support_rooms"."kind" IN ('support', 'operations'));--> statement-breakpoint
DROP INDEX IF EXISTS "support_rooms_principal_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "support_rooms_principal_uq" ON "support_rooms" USING btree ("principal_user_id");--> statement-breakpoint
DROP FUNCTION pg_temp.agent_voice_problem(jsonb);--> statement-breakpoint
DROP FUNCTION pg_temp.agent_voice_of(jsonb, text);
