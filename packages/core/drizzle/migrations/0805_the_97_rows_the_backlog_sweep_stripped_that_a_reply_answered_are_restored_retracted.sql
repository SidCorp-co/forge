-- ISS-2207 / ISS-2193 (window 12 follow-up): the remainder of the 97 messages the 2026-12-24 13:08Z backlog sweep's `retractBacklogBlocks` stripped of their `output.voiced` block (the same predicate as 0804, which restored the unanswered ones owed: those now carry a voiced block and are not touched here).
--
-- Each remaining row is something that answered it, on any record of its chat room: restored with `voiced = { projects, backlog: true, basis: 'reconstructed', note: 'restored ISS-2207, basis lost' }` AND `voiced.retracted = { issue: 'ISS-2207', reason, answeredBy }`, so the owed read skips it and the record says why: `answeredBy` is the answering row's id. The first rule that holds names the row: (1) a non-report master post of a project the message was voiced to (the swept project set) follows it in the same thread (90 of the 97 in roto's read, the reason says a master of its project answered); (2) else the first reply of any other kind follows it (a room agent's session reply, an answered_elsewhere record, a non-report post of another project's master, or a message of another person); the reason says another reply followed. `projects` is the set of `payload.projectId` over the row's 13:08Z events; `basis` is lost and marked 'reconstructed', never invented.
--
-- Rows it cannot represent: a row that no reply follows is 0804's (owed), and a row whose outbox events are gone from `pipeline_outbox` is not found (the swept set is the oracle's: 97 on forge_dev).
--
-- ROLLBACK: as 0804's.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
WITH "swept" AS (
  SELECT (e."payload"->>'askId')::uuid AS "id",
         jsonb_agg(DISTINCT e."payload"->>'projectId' ORDER BY e."payload"->>'projectId') AS "projects"
    FROM "pipeline_outbox" e
   WHERE e."type" = 'roomAsk.asked'
     AND e."created_at" >= '2026-12-24 13:08:00+00' AND e."created_at" < '2026-12-24 13:10:00+00'
     AND e."payload"->>'askId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   GROUP BY 1
), "target" AS (
  SELECT m."id", s."projects", mp."id" AS "master_post_id", ans."id" AS "answer_id"
    FROM "support_actions" m
    JOIN "swept" s ON s."id" = m."id"
    LEFT JOIN LATERAL (
      SELECT p."id" FROM "support_actions" p
        JOIN "support_rooms" pr ON pr."id" = p."room_id"
        JOIN "support_rooms" mr ON mr."id" = m."room_id" AND mr."rid" = pr."rid"
       WHERE p."kind" = 'routed' AND p."tool" = 'master_post' AND p."input"->>'report' IS NULL
         AND p."thread" = m."thread" AND p."created_at" > m."created_at"
         AND jsonb_exists(s."projects", COALESCE(p."input"->>'for', p."project_id"::text))
       ORDER BY p."created_at" LIMIT 1) mp ON true
    LEFT JOIN LATERAL (
      SELECT p."id" FROM "support_actions" p
        JOIN "support_rooms" pr ON pr."id" = p."room_id"
        JOIN "support_rooms" mr ON mr."id" = m."room_id" AND mr."rid" = pr."rid"
       WHERE p."thread" = m."thread" AND p."created_at" > m."created_at"
         AND ((p."kind" = 'routed' AND p."tool" = 'master_post' AND p."input"->>'report' IS NULL)
           OR (p."kind" = 'reply' AND p."actor_kind" = 'session')
           OR (p."kind" = 'routed' AND p."tool" = 'answered_elsewhere')
           OR (p."kind" = 'message_in' AND p."actor_kind" = 'member' AND p."actor_key" IS DISTINCT FROM m."actor_key"))
       ORDER BY p."created_at" LIMIT 1) ans ON true
   WHERE m."kind" = 'message_in' AND NOT jsonb_exists(COALESCE(m."output", '{}'::jsonb), 'voiced')
)
UPDATE "support_actions" m
SET "output" = jsonb_set(COALESCE(m."output", '{}'::jsonb), '{voiced}', jsonb_build_object('projects', t."projects", 'backlog', true, 'basis', 'reconstructed', 'note', 'restored ISS-2207, basis lost',
      'retracted', jsonb_build_object('issue', 'ISS-2207', 'answeredBy', COALESCE(t."master_post_id", t."answer_id"),
        'reason', CASE WHEN t."master_post_id" IS NOT NULL
          THEN 'answered: a master of a project it was voiced to posted after it in the thread (restored ISS-2207, basis lost)'
          ELSE 'answered: another reply followed it in the thread (restored ISS-2207, basis lost)' END)))
FROM "target" t
WHERE m."id" = t."id" AND t."answer_id" IS NOT NULL;
