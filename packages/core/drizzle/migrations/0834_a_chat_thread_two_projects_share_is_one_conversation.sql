-- ISS-2109 c4. A shared room's thread held a second record per project, its venue followed by the
-- project id, and each message both bindings took was stored in both. Each is folded into the venue's
-- own conversation: one row per transport id, every reference moved to it, seq redrawn in time order.
-- The search passages of a folded conversation are derived from its messages and are rebuilt.
-- ROLLBACK: none; restore the conversation tables from before the deploy.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
DO $merge$
DECLARE
  bad record;
  col record;
  held bigint;
BEGIN
  CREATE TEMP TABLE m0834_conv ON COMMIT DROP AS
    SELECT c."id", left(c."external_id", length(c."external_id") - 37) AS venue, c."created_at"
    FROM "conversations" c
    WHERE c."adapter" = 'rocketchat'
      AND c."external_id" ~ '^[^ ]+ [^ ]+ [^ ]+ [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  -- a venue with no conversation of its own takes its oldest per-project record as that one
  UPDATE "conversations" AS c SET "external_id" = k.venue
  FROM (
    SELECT DISTINCT ON (q.venue) q."id", q.venue FROM m0834_conv q
    WHERE NOT EXISTS (SELECT 1 FROM "conversations" b WHERE b."adapter" = 'rocketchat' AND b."external_id" = q.venue)
    ORDER BY q.venue, q."created_at", q."id"
  ) AS k
  WHERE c."id" = k."id";

  CREATE TEMP TABLE m0834_merge ON COMMIT DROP AS
    SELECT q."id" AS from_id, t."id" AS to_id
    FROM m0834_conv q JOIN "conversations" t ON t."adapter" = 'rocketchat' AND t."external_id" = q.venue
    WHERE q."id" <> t."id";

  CREATE TEMP TABLE m0834_msg ON COMMIT DROP AS
    SELECT m."id", m."conversation_id" AS from_id, g.to_id, m."seq", m."external_id", m."role", m."content", m."created_at",
      m."id" AS kept
    FROM "conversation_messages" m
    JOIN (SELECT from_id, to_id FROM m0834_merge UNION SELECT to_id, to_id FROM m0834_merge) g
      ON g.from_id = m."conversation_id";

  -- one transport id of one venue is one message: the venue's own copy is kept, else the oldest
  UPDATE m0834_msg AS m SET kept = k."id"
  FROM (
    SELECT DISTINCT ON (to_id, "external_id") "id", to_id, "external_id", from_id FROM m0834_msg
    WHERE "external_id" IS NOT NULL
    ORDER BY to_id, "external_id", (from_id <> to_id), ("role" <> 'assistant'), "created_at", "id"
  ) AS k
  WHERE m.to_id = k.to_id AND m."external_id" = k."external_id" AND m.from_id <> k.from_id;

  SELECT m."id", m.kept, m."external_id" INTO bad
  FROM m0834_msg m JOIN m0834_msg k ON k."id" = m.kept
  WHERE m."id" <> m.kept AND m."content" <> k."content" LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'conversation_messages % and %: transport id % is held with two texts, so neither can be dropped', bad."id", bad.kept, bad."external_id";
  END IF;

  SELECT g.to_id INTO bad
  FROM (SELECT from_id, to_id FROM m0834_merge UNION SELECT to_id, to_id FROM m0834_merge) g
  JOIN "conversation_windows" w ON w."conversation_id" = g.from_id AND w."claimed_at" IS NULL AND w."closed_at" IS NULL
  GROUP BY g.to_id HAVING count(*) > 1 LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'conversations %: two of its records hold a collecting window, and one conversation holds one', bad.to_id;
  END IF;

  CREATE TEMP TABLE m0834_dup ON COMMIT DROP AS SELECT "id", kept FROM m0834_msg WHERE "id" <> kept;

  UPDATE "conversation_nodes" AS n SET "born_message_id" = d.kept FROM m0834_dup d WHERE n."born_message_id" = d."id";
  -- a message placed from both records keeps both placements, the folded one's after the kept one's
  UPDATE "conversation_placements" AS p
  SET "message_id" = d.kept,
      "ord" = p."ord" + 1 + coalesce((SELECT max(x."ord") FROM "conversation_placements" x
        WHERE x."message_id" = d.kept AND x."revision" = p."revision"), -1)
  FROM m0834_dup d WHERE p."message_id" = d."id";
  UPDATE "conversation_asks" AS a SET "sent_message_id" = d.kept FROM m0834_dup d WHERE a."sent_message_id" = d."id";
  UPDATE "conversation_asks" AS a SET "settled_message_id" = d.kept FROM m0834_dup d WHERE a."settled_message_id" = d."id";
  UPDATE "conversation_decisions" AS x SET "source_message_id" = d.kept FROM m0834_dup d WHERE x."source_message_id" = d."id";
  FOR bad IN SELECT "id", kept FROM m0834_dup LOOP
    UPDATE "conversation_decisions" SET "evidence" = array_replace("evidence", bad."id", bad.kept) WHERE bad."id" = ANY("evidence");
  END LOOP;
  UPDATE "questionnaire_batches" AS q SET "message_id" = d.kept FROM m0834_dup d WHERE q."message_id" = d."id";
  UPDATE "questionnaire_batches" AS q SET "answers_message_id" = d.kept FROM m0834_dup d WHERE q."answers_message_id" = d."id";
  UPDATE "suggestions" AS s SET "conversation_message_id" = d.kept FROM m0834_dup d WHERE s."conversation_message_id" = d."id";

  -- where every old (record, seq) lands: windows are ranges of seq
  CREATE TEMP TABLE m0834_seq ON COMMIT DROP AS
    SELECT "id", to_id, row_number() OVER (PARTITION BY to_id ORDER BY "created_at", (from_id <> to_id), "seq", "id")::int AS seq
    FROM m0834_msg WHERE "id" = kept;

  CREATE TEMP TABLE m0834_window ON COMMIT DROP AS
    SELECT w."id", g.to_id, min(s.seq) AS first_seq, max(s.seq) AS last_seq
    FROM "conversation_windows" w
    JOIN (SELECT from_id, to_id FROM m0834_merge UNION SELECT to_id, to_id FROM m0834_merge) g ON g.from_id = w."conversation_id"
    LEFT JOIN m0834_msg m ON m.from_id = w."conversation_id" AND m."seq" BETWEEN w."first_seq" AND w."last_seq"
    LEFT JOIN m0834_seq s ON s."id" = m.kept
    GROUP BY w."id", g.to_id;
  SELECT "id" INTO bad FROM m0834_window WHERE first_seq IS NULL LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'conversation_windows %: its seq range names no held message', bad."id";
  END IF;

  DELETE FROM "conversation_messages" WHERE "id" IN (SELECT "id" FROM m0834_dup);
  UPDATE "conversation_messages" AS m SET "seq" = -s.seq, "conversation_id" = s.to_id FROM m0834_seq s WHERE m."id" = s."id";
  UPDATE "conversation_messages" AS m SET "seq" = s.seq FROM m0834_seq s WHERE m."id" = s."id";
  UPDATE "conversation_windows" AS w SET "conversation_id" = n.to_id, "first_seq" = n.first_seq, "last_seq" = n.last_seq
  FROM m0834_window n WHERE w."id" = n."id";

  UPDATE "conversation_nodes" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "conversation_placements" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "conversation_asks" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "conversation_decisions" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "conversation_attachments" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "preference_changes" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "chat_decision_sets" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "chat_proposals" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "support_actions" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "report_executions" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "questionnaire_batches" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "chat_decision_failures" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "onboardings" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "widget_sessions" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;
  UPDATE "support_reply_verdicts" AS x SET "conversation_id" = g.to_id FROM m0834_merge g WHERE x."conversation_id" = g.from_id;

  -- a project the folded record names and the kept one does not moves over; a repeat goes with its record
  FOR bad IN
    SELECT p."id", g.to_id, p."user_id", p."external_key"
    FROM "conversation_participants" p JOIN m0834_merge g ON g.from_id = p."conversation_id"
    ORDER BY p."added_at", p."id"
  LOOP
    UPDATE "conversation_participants" SET "conversation_id" = bad.to_id
    WHERE "id" = bad."id" AND NOT EXISTS (
      SELECT 1 FROM "conversation_participants" t
      WHERE t."conversation_id" = bad.to_id AND t."removed_at" IS NULL
        AND (t."user_id" = bad."user_id" OR (bad."user_id" IS NULL AND t."external_key" = bad."external_key")));
  END LOOP;
  FOR bad IN SELECT p."user_id", p."conversation_id", g.to_id FROM "conversation_pins" p JOIN m0834_merge g ON g.from_id = p."conversation_id" LOOP
    UPDATE "conversation_pins" SET "conversation_id" = bad.to_id
    WHERE "user_id" = bad."user_id" AND "conversation_id" = bad."conversation_id" AND NOT EXISTS (
      SELECT 1 FROM "conversation_pins" t WHERE t."user_id" = bad."user_id" AND t."conversation_id" = bad.to_id);
  END LOOP;

  DELETE FROM "conversation_passages" WHERE "conversation_id" IN (SELECT from_id FROM m0834_merge UNION SELECT to_id FROM m0834_merge);
  DELETE FROM "conversation_index_state" WHERE "conversation_id" IN (SELECT from_id FROM m0834_merge UNION SELECT to_id FROM m0834_merge);

  -- the delete below cascades, so a table this file does not move aborts it by name
  FOR col IN
    SELECT c."table_name" AS name FROM information_schema.columns c
    WHERE c."table_schema" = 'public' AND c."column_name" = 'conversation_id'
      AND c."table_name" NOT IN ('conversation_participants', 'conversation_pins')
  LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE conversation_id IN (SELECT from_id FROM m0834_merge)', col.name) INTO held;
    IF held > 0 THEN
      RAISE EXCEPTION '%: % row(s) still name a conversation being folded', col.name, held;
    END IF;
  END LOOP;

  DELETE FROM "conversations" WHERE "id" IN (SELECT from_id FROM m0834_merge);
END $merge$;
