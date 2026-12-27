-- ISS-2282: the needs-info page teaches `stillWaits` sent alone (FB-1596) and whose word settles a product question
-- (FB-1546). Changed only while the page is still as last seeded (version 21); one an administrator wrote stays theirs.
--
-- ROLLBACK: write the earlier text through PUT /api/admin/teaching/<slug>; 0768 holds it.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "teaching_snapshots"
SET "entries" = jsonb_set(
    jsonb_set("entries", '{guide-pipeline-and-issue-lifecycle-needs-info,body}',
      to_jsonb(replace("entries" #>> '{guide-pipeline-and-issue-lifecycle-needs-info,body}', '`stillWaits` is refused by name on a question whose issue is not parked', 'Sent alone, with no `optionId` and no `text`, `{ round, stillWaits: { reason } }` answers nothing: the question stays open for who owes it, and the comments on the issue so far are not counted as its answer again. Send it where what you read is not that person''s ruling, never a text of your own. A product question put to the person who decides it is theirs on any profile: an agent answers it only with `source: { decision }`, and where their words are none of the options, `text` is that decision''s value word for word. `stillWaits` is refused by name on a question whose issue is not parked'))),
    '{guide-pipeline-and-issue-lifecycle-needs-info,version}', '22'::jsonb)
WHERE "org_id" IS NULL AND "project_id" IS NULL AND "state" = 'active'
  AND "entries" #>> '{guide-pipeline-and-issue-lifecycle-needs-info,version}' = '21';
