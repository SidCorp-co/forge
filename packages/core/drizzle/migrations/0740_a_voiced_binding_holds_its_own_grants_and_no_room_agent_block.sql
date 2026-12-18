-- ISS-1885 (REQ-128, owner ruling: legacy deleted): a Rocket.Chat binding that names `masterVoice` is
-- voiced by its project's master and has no room agent, so the `agent` block it still carries from
-- before its conversion is a second source for the room. What a voiced room reads from it
-- (`support/grants.ts:supportConfigOf`: `grants`, `readers`, `answers`, `rooms`) moves onto `masterVoice`
-- itself, and the block is removed; its `product` and `persona` brief a room session that no longer
-- runs for the room and go with it. core refuses a binding naming both from now on
-- (MASTER_VOICE_WITH_AGENT).
--
-- The migration never skips or drops a binding in silence. A binding it cannot represent aborts the
-- deploy naming the row and why: an `agent` key the voice has no place for (`ownerRoom`,
-- `checks`, `limits`, `announce`, or `projects` the voice does not already name); a `grants`,
-- `readers`, `answers` or `rooms` the voice already holds with another value; a `masterVoice` or `agent` that
-- is no object. Fix that row, then deploy again. Every binding that changes takes a new revision;
-- nothing else is written.
--
-- ROLLBACK: none needed for the data; the removed `product` and `persona` brief nothing that runs. To
-- restore the shape, copy `masterVoice.grants|readers|answers` back under `agent`.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE FUNCTION pg_temp.voice_move_problem(c jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  agent jsonb := c -> 'agent';
  voice jsonb := c -> 'masterVoice';
  stray text;
  field text;
BEGIN
  IF jsonb_typeof(agent) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(agent) IS DISTINCT FROM 'object' THEN
    RETURN 'its `agent` is no object';
  END IF;
  IF jsonb_typeof(voice) IS DISTINCT FROM 'object' THEN
    RETURN 'its `masterVoice` is no object';
  END IF;
  SELECT string_agg(k, ', ' ORDER BY k) INTO stray
    FROM jsonb_object_keys(agent) AS k
   WHERE k NOT IN ('product', 'persona', 'readers', 'answers', 'grants', 'rooms', 'projects')
     AND jsonb_typeof(agent -> k) <> 'null';
  IF stray IS NOT NULL THEN
    RETURN format('its `agent` holds %s, which a voiced binding has no place for', stray);
  END IF;
  IF jsonb_typeof(agent -> 'projects') = 'array'
     AND (jsonb_typeof(voice -> 'projects') IS DISTINCT FROM 'array' OR NOT (voice -> 'projects') @> (agent -> 'projects')) THEN
    RETURN 'its `agent.projects` names a project `masterVoice.projects` does not';
  ELSIF jsonb_typeof(agent -> 'projects') NOT IN ('array', 'null') THEN
    RETURN 'its `agent.projects` is no array';
  END IF;
  FOREACH field IN ARRAY ARRAY['grants', 'readers', 'answers', 'rooms'] LOOP
    IF jsonb_typeof(agent -> field) IS DISTINCT FROM 'null' AND agent ? field
       AND voice ? field AND voice -> field <> agent -> field THEN
      RETURN format('its `agent.%s` and `masterVoice.%s` hold different values', field, field);
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;--> statement-breakpoint
DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('binding %s (project %s, label ''%s''): %s', id, project_id, label, pg_temp.voice_move_problem(config)), '; ' ORDER BY id)
    INTO problems
    FROM integration_bindings
   WHERE provider = 'rocketchat' AND config ? 'masterVoice' AND config ? 'agent'
     AND pg_temp.voice_move_problem(config) IS NOT NULL;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'migration 0740: a voiced binding holds an agent block that cannot move onto its masterVoice: %. Fix each row, then deploy again.', problems;
  END IF;
END $$;--> statement-breakpoint
UPDATE integration_bindings
   SET config = (config - 'agent') || jsonb_build_object('masterVoice',
         (config -> 'masterVoice')
         || CASE WHEN jsonb_typeof(config #> '{agent,grants}') IS NOT NULL AND jsonb_typeof(config #> '{agent,grants}') <> 'null'
                 THEN jsonb_build_object('grants', config #> '{agent,grants}') ELSE '{}'::jsonb END
         || CASE WHEN jsonb_typeof(config #> '{agent,readers}') IS NOT NULL AND jsonb_typeof(config #> '{agent,readers}') <> 'null'
                 THEN jsonb_build_object('readers', config #> '{agent,readers}') ELSE '{}'::jsonb END
         || CASE WHEN jsonb_typeof(config #> '{agent,answers}') IS NOT NULL AND jsonb_typeof(config #> '{agent,answers}') <> 'null'
                 THEN jsonb_build_object('answers', config #> '{agent,answers}') ELSE '{}'::jsonb END
         || CASE WHEN jsonb_typeof(config #> '{agent,rooms}') IS NOT NULL AND jsonb_typeof(config #> '{agent,rooms}') <> 'null'
                 THEN jsonb_build_object('rooms', config #> '{agent,rooms}') ELSE '{}'::jsonb END),
       revision = revision + 1,
       updated_at = now()
 WHERE provider = 'rocketchat' AND config ? 'masterVoice' AND config ? 'agent';--> statement-breakpoint
DROP FUNCTION pg_temp.voice_move_problem(jsonb);
