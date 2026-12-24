-- ISS-2207 / ISS-2193 (window 12 follow-up): 97 member messages lost their whole `output.voiced` block when the 2026-12-24 13:08Z startup sweep's `retractBacklogBlocks` stripped it, so no master's owed read lists them and nothing says why. Roto's oracle (/home/dev/forge-local-docs/window11/stripped-voiced-97.json, read-only on forge_dev) identifies them: a `message_in` whose id is `payload.askId` of a `roomAsk.asked` outbox event created in [13:08:00Z, 13:10:00Z) AND whose output has no `voiced` key. Same predicate here, read from the rows, so it restores exactly the rows still stripped when it runs.
--
-- THIS MIGRATION (0804) restores only the rows nobody answered: no reply of ANY kind follows the message in its thread, on any record of the chat room (a non-report master post of any project, a room agent's session reply, an answered_elsewhere record, or a message of another person). Those are owed again, restored with `voiced = { projects, backlog: true, basis: 'reconstructed', note: 'restored ISS-2207, basis lost' }`. `projects` is the set of `payload.projectId` over the row's 13:08Z events: what the sweep wrote. `basis` is NOT recoverable (no record of it exists): 'reconstructed' marks it, it is never a guess at the original ('only' | 'thread' | 'named' | 'clarifier' | 'placed'). 0805 restores the rest, retracted.
-- It is its own file so it can be reviewed, and held out of a landing, apart from 0805: roto reads these rows by hand before any master is woken on them, and a master must not answer a day-old message again. Restoring one makes it owed on that project's next owed read; the owed read still applies the person test, the exchange test and the 3-day age bound.
--
-- The rows the oracle says no master post follows (7, all in sidchat, written by lucy and thanhnh; roto's note that all 7 are the owner's does not match the file: its `owner` flag marks 7 other rows, listed after):
--   eb59d45b-5af1-4d3e-889d-20f14c7d786b  sidchat  thread bEh7nazhhNbyBi2HD  2026-12-23T14:28:05.991Z  lucy  answering row: none expected (the oracle reads no master post after it); the statement restores it owed only if no reply of any kind exists, else 0805 retracts it naming that row
--   f5801ca9-99b7-421c-857e-373a2cdc4bf3  sidchat  thread bEh7nazhhNbyBi2HD  2026-12-23T14:41:42.823Z  thanhnh  answering row: none expected (the oracle reads no master post after it); the statement restores it owed only if no reply of any kind exists, else 0805 retracts it naming that row
--   506697b2-47ed-481b-bf97-7714289e591b  sidchat  thread bEh7nazhhNbyBi2HD  2026-12-23T14:43:01.039Z  lucy  answering row: none expected (the oracle reads no master post after it); the statement restores it owed only if no reply of any kind exists, else 0805 retracts it naming that row
--   cb0dcfc0-5dc3-49cc-b5ce-6061787ecfd8  sidchat  thread bEh7nazhhNbyBi2HD  2026-12-23T15:24:33.941Z  lucy  answering row: none expected (the oracle reads no master post after it); the statement restores it owed only if no reply of any kind exists, else 0805 retracts it naming that row
--   ee5de2bd-3353-47d4-920d-92b620ce2e63  sidchat  thread bEh7nazhhNbyBi2HD  2026-12-23T15:24:34.016Z  lucy  answering row: none expected (the oracle reads no master post after it); the statement restores it owed only if no reply of any kind exists, else 0805 retracts it naming that row
--   00b16f00-1ca8-4032-b3e9-bb1f05d7ba48  sidchat  thread bEh7nazhhNbyBi2HD  2026-12-23T15:24:34.701Z  lucy  answering row: none expected (the oracle reads no master post after it); the statement restores it owed only if no reply of any kind exists, else 0805 retracts it naming that row
--   e3fedf29-bd85-4610-a523-517b6c619ff5  sidchat  thread bEh7nazhhNbyBi2HD  2026-12-23T15:54:12.156Z  lucy  answering row: none expected (the oracle reads no master post after it); the statement restores it owed only if no reply of any kind exists, else 0805 retracts it naming that row
-- The 7 rows the oracle flags as the owner's (agenfold 3, forge 4), each followed by a master post in the oracle, so 0805 retracts them unless the post is another project's, in which case they stay owed here:
--   bcbfa124-ebec-493d-829b-53465bda05c6  agenfold  thread W2Cg6pmuXlk8ekUse  2026-12-23T15:24:46.741Z  chuongld  answering row: the first master post of the project after it, stamped by 0805 as voiced.retracted.answeredBy
--   9f9312da-857e-4298-a716-8e1a7c7631c1  agenfold  thread W2Cg6pmuXlk8ekUse  2026-12-23T15:31:10.686Z  chuongld  answering row: the first master post of the project after it, stamped by 0805 as voiced.retracted.answeredBy
--   b6294f4e-aa72-4964-82d7-717d4b7a4a10  agenfold  thread W2Cg6pmuXlk8ekUse  2026-12-23T16:06:43.484Z  chuongld  answering row: the first master post of the project after it, stamped by 0805 as voiced.retracted.answeredBy
--   f0135d11-a4fc-4133-9292-1023e99276fe  forge  thread BjLENFJvqGoEwjhwq  2026-12-24T08:38:03.312Z  chuongld  answering row: the first master post of the project after it, stamped by 0805 as voiced.retracted.answeredBy
--   2f12ded8-7fda-4aa1-aa74-db46c15cfc98  forge  thread BjLENFJvqGoEwjhwq  2026-12-24T09:07:19.273Z  chuongld  answering row: the first master post of the project after it, stamped by 0805 as voiced.retracted.answeredBy
--   3c82d2e1-386a-4f01-8ed9-910258c3cdae  forge  thread BjLENFJvqGoEwjhwq  2026-12-24T09:54:27.026Z  chuongld  answering row: the first master post of the project after it, stamped by 0805 as voiced.retracted.answeredBy
--   7daf58be-3a8f-446b-bb9d-32ee385ae7f8  forge  thread BjLENFJvqGoEwjhwq  2026-12-24T10:13:49.484Z  chuongld  answering row: the first master post of the project after it, stamped by 0805 as voiced.retracted.answeredBy
--
-- Roto's check before any master is woken, read-only: for each id above, `SELECT id, output->'voiced' FROM support_actions WHERE id = '<id>'` shows `voiced.retracted` (answered, with `answeredBy`) or none (owed).
--
-- ROLLBACK: `UPDATE support_actions SET output = output - 'voiced' WHERE output->'voiced'->>'basis' = 'reconstructed' AND output->'voiced'->>'note' = 'restored ISS-2207, basis lost'` returns every row this and 0805 restored to the stripped state.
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
SET "output" = jsonb_set(COALESCE(m."output", '{}'::jsonb), '{voiced}', jsonb_build_object('projects', t."projects", 'backlog', true, 'basis', 'reconstructed', 'note', 'restored ISS-2207, basis lost'))
FROM "target" t
WHERE m."id" = t."id" AND t."answer_id" IS NULL;
