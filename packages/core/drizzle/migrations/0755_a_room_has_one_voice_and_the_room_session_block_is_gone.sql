-- ISS-2027 (REQ-140 BC-3): a room has one voice, its project's master, so a `rocketchat` binding's
-- `roomSession` block (one long-running session answers every room the binding names, ISS-1678) is
-- retired: core refuses the key by name from now on and nothing reads it. Each binding that still
-- carries it becomes the voiced binding it stands for: `roomSession.projects` becomes
-- `masterVoice.projects`, and an `agent` block beside it moves onto the voice the way 0740 moves it.
--
-- The migration never skips or drops a binding in silence. A binding it cannot represent aborts the
-- deploy naming the row and why: a `roomSession` that holds a key the voice has no place for
-- (`delegation`: the acts a master takes in a voiced room are its own permissions, not a binding's
-- grant), an `unansweredMinutes` other than the keeper's own 10, `projects` that is no array of
-- slugs; a `masterVoice` that is no object or names fewer projects than the `roomSession`; an `agent`
-- block 0740's rules refuse (a key the voice has no place for, a `grants`, `readers`, `answers` or
-- `rooms` the voice holds with another value, `projects` the voice does not name). Fix that row, then
-- deploy again. Every binding that changes takes a new revision; nothing else is written. A
-- `roomSession` that is JSON null is only removed.
--
-- ROLLBACK: none for the data. To restore the shape, copy `masterVoice.projects` back under
-- `roomSession.projects` and remove `masterVoice`; the removed `unansweredMinutes` was the default.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE FUNCTION pg_temp.room_voice_of(c jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  rs jsonb := c -> 'roomSession';
  agent jsonb := CASE WHEN jsonb_typeof(c -> 'agent') = 'object' THEN c -> 'agent' ELSE '{}'::jsonb END;
  voice jsonb := CASE WHEN jsonb_typeof(c -> 'masterVoice') = 'object' THEN c -> 'masterVoice' ELSE '{}'::jsonb END;
  field text;
BEGIN
  voice := jsonb_build_object('projects', COALESCE(voice -> 'projects', rs -> 'projects')) || (voice - 'projects');
  FOREACH field IN ARRAY ARRAY['grants', 'readers', 'answers', 'rooms'] LOOP
    IF jsonb_typeof(agent -> field) IS NOT NULL AND jsonb_typeof(agent -> field) <> 'null' AND NOT voice ? field THEN
      voice := voice || jsonb_build_object(field, agent -> field);
    END IF;
  END LOOP;
  RETURN voice;
END
$$;--> statement-breakpoint
CREATE FUNCTION pg_temp.room_voice_problem(c jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  rs jsonb := c -> 'roomSession';
  agent jsonb := c -> 'agent';
  voice jsonb := c -> 'masterVoice';
  stray text;
  field text;
BEGIN
  IF jsonb_typeof(rs) IS DISTINCT FROM 'object' THEN RETURN 'its `roomSession` is no object'; END IF;
  SELECT string_agg(k, ', ' ORDER BY k) INTO stray
    FROM jsonb_object_keys(rs) AS k
   WHERE k NOT IN ('projects', 'unansweredMinutes') AND jsonb_typeof(rs -> k) <> 'null';
  IF stray IS NOT NULL THEN
    RETURN format('its `roomSession` holds %s, which a voiced binding has no place for', stray);
  END IF;
  IF jsonb_typeof(rs -> 'unansweredMinutes') NOT IN ('null') AND rs -> 'unansweredMinutes' <> '10'::jsonb THEN
    RETURN format('its `roomSession.unansweredMinutes` is %s, and a voiced room keeps no wait of its own (the keeper''s is 10)', rs ->> 'unansweredMinutes');
  END IF;
  IF jsonb_typeof(rs -> 'projects') IS DISTINCT FROM 'array' OR jsonb_array_length(rs -> 'projects') = 0 THEN
    RETURN 'its `roomSession.projects` is no array of project slugs';
  END IF;
  IF c ? 'masterVoice' AND jsonb_typeof(voice) <> 'null' THEN
    IF jsonb_typeof(voice) <> 'object' THEN RETURN 'its `masterVoice` is no object'; END IF;
    IF jsonb_typeof(voice -> 'projects') IS DISTINCT FROM 'array' OR NOT (voice -> 'projects') @> (rs -> 'projects') THEN
      RETURN 'its `roomSession.projects` names a project `masterVoice.projects` does not';
    END IF;
  END IF;
  IF c ? 'agent' AND jsonb_typeof(agent) <> 'null' THEN
    IF jsonb_typeof(agent) <> 'object' THEN RETURN 'its `agent` is no object'; END IF;
    SELECT string_agg(k, ', ' ORDER BY k) INTO stray
      FROM jsonb_object_keys(agent) AS k
     WHERE k NOT IN ('product', 'persona', 'readers', 'answers', 'grants', 'rooms', 'projects')
       AND jsonb_typeof(agent -> k) <> 'null';
    IF stray IS NOT NULL THEN
      RETURN format('its `agent` holds %s, which a voiced binding has no place for', stray);
    END IF;
    IF jsonb_typeof(agent -> 'projects') = 'array'
       AND NOT (pg_temp.room_voice_of(c) -> 'projects') @> (agent -> 'projects') THEN
      RETURN 'its `agent.projects` names a project the voice does not';
    ELSIF jsonb_typeof(agent -> 'projects') NOT IN ('array', 'null') THEN
      RETURN 'its `agent.projects` is no array';
    END IF;
    FOREACH field IN ARRAY ARRAY['grants', 'readers', 'answers', 'rooms'] LOOP
      IF jsonb_typeof(agent -> field) IS DISTINCT FROM 'null' AND agent ? field
         AND jsonb_typeof(voice -> field) IS NOT NULL AND voice -> field <> agent -> field THEN
        RETURN format('its `agent.%s` and `masterVoice.%s` hold different values', field, field);
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('binding %s (project %s, label ''%s''): %s', id, project_id, label, pg_temp.room_voice_problem(config)), '; ' ORDER BY id)
    INTO problems
    FROM integration_bindings
   WHERE provider = 'rocketchat' AND jsonb_typeof(config -> 'roomSession') IS NOT NULL
     AND jsonb_typeof(config -> 'roomSession') <> 'null'
     AND pg_temp.room_voice_problem(config) IS NOT NULL;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'migration 0755: a binding holds a roomSession block that cannot become a masterVoice: %. Fix each row, then deploy again.', problems;
  END IF;
END $$;--> statement-breakpoint
UPDATE integration_bindings
   SET config = (config - 'roomSession' - 'agent') || jsonb_build_object('masterVoice', pg_temp.room_voice_of(config)),
       revision = revision + 1,
       updated_at = now()
 WHERE provider = 'rocketchat' AND jsonb_typeof(config -> 'roomSession') = 'object';--> statement-breakpoint
UPDATE integration_bindings
   SET config = config - 'roomSession',
       revision = revision + 1,
       updated_at = now()
 WHERE provider = 'rocketchat' AND jsonb_typeof(config -> 'roomSession') = 'null';--> statement-breakpoint
DROP FUNCTION pg_temp.room_voice_problem(jsonb);--> statement-breakpoint
DROP FUNCTION pg_temp.room_voice_of(jsonb);
