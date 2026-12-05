-- A support group's per-person cap is counted per minute (ISS-1601, owner ruling 2026-12-05: 30 an
-- hour is far too low; thirty a minute). `messagesPerUserPerHour` left the `limits` of a Rocket.Chat
-- `support` and `agent` block for `messagesPerUserPerMinute`, whose schema is strict, so a stored
-- document still holding the hourly figure would no longer validate. An hourly figure is never read
-- as a per-minute one, so the key is stripped from every binding's and connection's config where it
-- stands (the one binding known to hold it, sidchat's 300 an hour, may be dropped, the owner said),
-- and a `limits` left empty goes with it; the room then runs under the default of thirty a minute.
-- A binding whose document changed takes a new revision. Nothing else changes.
--
-- ROLLBACK: none needed; the key carried a limit no code reads any more, and the old figure cannot
-- be restated per minute.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE FUNCTION pg_temp.without_hourly_cap(c jsonb, block text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(c -> block -> 'limits') IS DISTINCT FROM 'object'
      OR NOT (c -> block -> 'limits' ? 'messagesPerUserPerHour') THEN c
    WHEN (c -> block -> 'limits') - 'messagesPerUserPerHour' = '{}'::jsonb THEN c #- ARRAY[block, 'limits']
    ELSE c #- ARRAY[block, 'limits', 'messagesPerUserPerHour']
  END
$$;--> statement-breakpoint
UPDATE integration_bindings
   SET config = pg_temp.without_hourly_cap(pg_temp.without_hourly_cap(config, 'support'), 'agent'),
       revision = revision + 1,
       updated_at = now()
 WHERE pg_temp.without_hourly_cap(pg_temp.without_hourly_cap(config, 'support'), 'agent') <> config;--> statement-breakpoint
UPDATE integration_connections
   SET config = pg_temp.without_hourly_cap(pg_temp.without_hourly_cap(config, 'support'), 'agent'),
       updated_at = now()
 WHERE pg_temp.without_hourly_cap(pg_temp.without_hourly_cap(config, 'support'), 'agent') <> config;--> statement-breakpoint
DROP FUNCTION pg_temp.without_hourly_cap(jsonb, text);
