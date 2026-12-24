-- ISS-2207 (window 11 judge): 0802 retracted EVERY row the 13:08Z backlog sweep carried since 2026-12-23 13:00Z, 92 messages in the Forge-Communicate room that no master posted after, 32 of them the owner's. A retraction is right only for a message that is answered or was not owed to the project it carries; the others are owed again.
--
-- Removes `output.voiced.retracted` (only the one 0802 wrote: issue = 'ISS-2207') from a row where ALL hold:
--   1. the row is a member `message_in` carrying `voiced.backlog = true` (the sweep's own mark) and projects it is voiced to;
--   2. NO master post follows it: no `master_post` that is not a report, in the same thread of any record of the same chat room, created after the message (a room agent's reply, a person's reply or answered_elsewhere does not count). The master-post rule, read in SQL, as roto's read-only count read it: 225 of the 265 rows 0802 retracted (of the 265 retracted: epod 92, sid-growth 68, agenfold 61, sidchat 39, orbit 5; the oracle `window11/wrongly-retracted.json` lists them);
--   3. the receiver's placement does not say another project: where the points it was placed on name projects, every project the row is voiced to is among them (the sweep chose some by thread owner or name, not by placement).
-- No row is deleted and no other field is touched. The owed read still applies the person test, the exchange test (placed under the v6 teaching only) and the 3-day age bound, so a restored row that is no wait stays unlisted. The restored rows carry `voiced.unretracted = 'ISS-2207'`.
--
-- Rows it CANNOT represent, named: (a) a row a master post follows: still retracted, the owed read would hide it as answered anyway; (b) a row whose placement names a project other than the one it was voiced to (the sweep's wrong choice, 14 of 39 placed rows read): it stays retracted, and the sweep re-carries it to the placed project if it is still unanswered within its 24-hour look-back; (c) the 97 rows the 16:34Z boot's `retractBacklogBlocks` stripped of their whole voiced block: nothing on those rows says which were swept, so none is restored here (the sweep now retracts with its reason and keeps the block).
--
-- ROLLBACK: `UPDATE support_actions SET output = jsonb_set(output #- '{voiced,unretracted}', '{voiced,retracted}', '{"issue":"ISS-2207","reason":"re-retracted"}'::jsonb) WHERE output->'voiced'->>'unretracted' = 'ISS-2207'`.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "support_actions" AS m
SET "output" = jsonb_set(m."output", '{voiced,unretracted}', '"ISS-2207"'::jsonb) #- '{voiced,retracted}'
WHERE m."kind" = 'message_in'
  AND m."actor_kind" = 'member'
  AND m."output"->'voiced'->>'backlog' = 'true'
  AND m."output"->'voiced'->'retracted'->>'issue' = 'ISS-2207'
  AND jsonb_array_length(COALESCE(m."output"->'voiced'->'projects', '[]'::jsonb)) > 0
  AND NOT (
    EXISTS (
      SELECT 1 FROM "conversation_placements" cp
        JOIN "conversation_messages" cm ON cm."id" = cp."message_id" AND cm."role" = 'user'
        JOIN "conversation_nodes" cn ON cn."id" = cp."node_id"
       WHERE cm."conversation_id" = m."conversation_id" AND cm."external_id" = m."external_id"
         AND cn."project_id" IS NOT NULL)
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(m."output"->'voiced'->'projects') AS v(project)
       WHERE NOT EXISTS (
         SELECT 1 FROM "conversation_placements" cp
           JOIN "conversation_messages" cm ON cm."id" = cp."message_id" AND cm."role" = 'user'
           JOIN "conversation_nodes" cn ON cn."id" = cp."node_id"
          WHERE cm."conversation_id" = m."conversation_id" AND cm."external_id" = m."external_id"
            AND cn."project_id"::text = v.project)))
  AND NOT EXISTS (
    SELECT 1 FROM "support_actions" p
      JOIN "support_rooms" pr ON pr."id" = p."room_id"
      JOIN "support_rooms" mr ON mr."id" = m."room_id" AND mr."rid" = pr."rid"
     WHERE p."kind" = 'routed'
       AND p."tool" = 'master_post'
       AND p."input"->>'report' IS NULL
       AND p."thread" = m."thread"
       AND p."created_at" > m."created_at");
