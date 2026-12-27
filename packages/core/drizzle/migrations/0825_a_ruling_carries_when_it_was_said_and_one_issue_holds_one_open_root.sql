-- ISS-2109. ROLLBACK: drop both columns and the constraint; a gathered point moves back by act `reparent`.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD COLUMN "source_message_id" uuid;--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD COLUMN "said_at" timestamp with time zone;--> statement-breakpoint
UPDATE "conversation_decisions" AS d SET "source_message_id" = s.message, "said_at" = s.at
FROM (
  SELECT DISTINCT ON (d2."id") d2."id" AS decision, m."id" AS message, m."created_at" AS at
  FROM "conversation_decisions" d2 JOIN "conversation_messages" m ON m."id" = ANY(d2."evidence")
  WHERE d2."basis" = 'stated'
  ORDER BY d2."id", m."created_at" DESC
) AS s
WHERE d."id" = s.decision;--> statement-breakpoint
DO $said$
DECLARE orphan uuid;
BEGIN
  SELECT "id" INTO orphan FROM "conversation_decisions" WHERE "basis" = 'stated' AND "said_at" IS NULL LIMIT 1;
  IF orphan IS NOT NULL THEN
    RAISE EXCEPTION 'conversation_decisions %: a stated decision whose evidence names no held message has no time it was said', orphan;
  END IF;
END $said$;--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_said_chk" CHECK ("basis" <> 'stated' OR ("said_at" IS NOT NULL AND "source_message_id" IS NOT NULL));--> statement-breakpoint
WITH roots AS (
  SELECT n."id", n."created_at", n."project_id", lower(btrim(n."fields" ->> 'issue')) AS subject,
    CASE WHEN c."shape" = 'group' AND split_part(c."external_id", ' ', 3) <> ''
      THEN c."adapter" || ' ' || split_part(c."external_id", ' ', 1) || ' ' || split_part(c."external_id", ' ', 2)
      ELSE c."id"::text END AS room
  FROM "conversation_nodes" n JOIN "conversations" c ON c."id" = n."conversation_id"
  WHERE n."parent_id" IS NULL AND n."state" IN ('open', 'waiting') AND btrim(coalesce(n."fields" ->> 'issue', '')) <> ''
), kept AS (
  SELECT "id", first_value("id") OVER (PARTITION BY room, "project_id", subject ORDER BY "created_at", "id") AS keeper
  FROM roots
)
UPDATE "conversation_nodes" AS n SET "parent_id" = k.keeper FROM kept k WHERE n."id" = k."id" AND k.keeper <> k."id";--> statement-breakpoint
WITH roots AS (
  SELECT n."id", n."created_at", n."project_id", lower(btrim(n."fields" ->> 'commit')) AS subject,
    CASE WHEN c."shape" = 'group' AND split_part(c."external_id", ' ', 3) <> ''
      THEN c."adapter" || ' ' || split_part(c."external_id", ' ', 1) || ' ' || split_part(c."external_id", ' ', 2)
      ELSE c."id"::text END AS room
  FROM "conversation_nodes" n JOIN "conversations" c ON c."id" = n."conversation_id"
  WHERE n."parent_id" IS NULL AND n."state" IN ('open', 'waiting') AND btrim(coalesce(n."fields" ->> 'commit', '')) <> ''
), kept AS (
  SELECT "id", first_value("id") OVER (PARTITION BY room, "project_id", subject ORDER BY "created_at", "id") AS keeper
  FROM roots
)
UPDATE "conversation_nodes" AS n SET "parent_id" = k.keeper FROM kept k WHERE n."id" = k."id" AND k.keeper <> k."id";--> statement-breakpoint
UPDATE "teaching_snapshots" AS t
SET "entries" = t."entries" || (SELECT coalesce(jsonb_object_agg(s.k, s.v), '{}'::jsonb)
    FROM jsonb_each(seed.entries) AS s(k, v) WHERE t."entries" #>> ARRAY[s.k, 'version'] = '1')
FROM (SELECT $teaching_seed${"guide-channel-tree": {"slug": "guide-channel-tree", "title": "The room’s tree: read the branch, look up a precedent, keep old context out", "summary": "How an agent answering a room works with its argument tree: read the message’s branch before answering and choose yourself whether to read another, look up the decisions already made before any question to a person, and archive what is closed.", "body": "## The room's tree: read the branch, look up a precedent, keep old context out\n\nA room keeps a tree of points: each is your own understanding of what a message meant in the\nproject's context, with the transcript id of the message, never its text. The tree, the asks you\nhold open and the decisions that stand are what stop a person being asked twice and a decision being\nflipped. You read it before you answer and write to it after; where a message belongs is your\nanalysis, and no rule fixes it.\n\n### Before you answer: read the message's branch\n\n1. `GET /api/conversations/<room>/tree/branch?message=<the message id>` is its main branch: the\n   path from the root to the point it was placed on (`path`), that point's details, the asks still\n   open (`openAsks`) and the decisions that stand (`decisions`). A message not yet placed answers\n   `placed: false` with an empty path; `GET …/tree/unplaced` lists the ones no placement covers.\n2. Read it as the person would: an open ask on the branch means they were already asked, a decision\n   means it is settled and a contradicting line is theirs to retract, not yours to follow.\n3. **You decide whether to read further.** `GET …/tree/nodes` lists the room's open points (a room's\n   points are its own: another room's are never handed to it), and `GET …/tree/branch?node=<point>`\n   reads any one of them, earlier or later than this message's. Read another branch where the message\n   points at it or the main branch leaves the answer open; skip it where the branch already holds\n   what you need. Nothing in code picks the branch for you.\n   `nodes` answers 100 points a read, oldest first; where it says `capped`, the rest follow at\n   `?after=<next>`.\n4. After you handled the message, place it (`POST …/tree/place`): open, attach, update or close a\n   point, in your own words, exact identifiers, amounts and names in `fields`. A message that needs\n   no reply (an \"ok\", an approval) is placed too, and you then reply `(nothing to add)`: the turn\n   completes silent only once every message of its window is placed, and a turn that declines with\n   a message unplaced fails, naming the messages it left unplaced.\n\n**One issue or commit is one tree.** Across the threads of a chat room, one open root carries a given\n`issue` or `commit` field. A second one, whether you `open` it, `update` a root to carry it or\n`reparent` a point to null, is refused `TREE_ROOT_SUBJECT_HELD` naming the root: attach under it or\nupdate it. It is refused rather than left to your judgement, as a second outstanding ask is, because\ntwo roots read as two cases, and showing the other root afterwards left one issue split over eleven.\nWhere the point goes under it stays yours.\n\n### Before any question to a person: look up the precedent\n\nA question costs a person's attention, and most of what you would ask a person has been decided.\nSo, before you put a choice to a person as a question, in this order:\n\n1. **Look up.** `GET …/tree/precedents?kind=<the kind of choice>&subject=<the case's words>&person=<who would be asked>`\n   returns the decisions that stand for this project that match, best first, each with `matchedOn`\n   and its statement, scope and conditions. Then read `alsoRead` in the answer: the owner's agreed\n   precedents are the project's knowledge rules `precedent-*`, and the cases it settles by itself\n   are in `low-impact-cases`; search them in the person's words (a precedent in neither the ledger\n   nor the rules is none).\n2. **A precedent covers the case** (its scope and conditions hold here): do what it decided, and\n   tell the person the result citing it (\"as you decided on <date> for <subject>\"); one message\n   undoes it. Never widen it past its scope.\n3. **None covers it, and the case is low impact and reversible:** do it on your reading of the\n   person, say the assumption in the reply, and say how to undo it.\n4. **Ask only about** money, credentials, an irreversible production act or direction. Reserve the\n   slot first (`POST …/tree/asks`); a refusal naming an earlier ask means they were already asked:\n   wait for that answer. Settle the ask when it is answered or dead, and record what they decided\n   (`POST …/tree/decisions`, with a `kind` worded as the kind of choice) so the next lookup finds it.\n\nA decision is dated by when the person said it, not by when you record it: name the message they\nsaid it in as `evidence` (none is refused `TREE_DECISION_SOURCE_MISSING`), and read `saidAt` before\nyou take one for a fresh answer.\n\n### Closed points leave your prompt, and come back when you ask\n\nA point you closed and will not touch again takes the archive marker (`POST …/tree/nodes/<point>/archive`\n`{ \"marked\": true }`). After one idle week it leaves `nodes` and the branch's details, which\nhold only the open and recent; `?archived=include` (or `only`) fetches them when you judge you need\nan older point, and `archivedLeftOut` on a branch says how many it kept back. Archiving deletes\nnothing and touches no decision: a decision made on an archived point still stands and still comes\nback in `decisions` and in a precedent lookup. A point an ask still waits on is never archived.\n\n### What you are handed, and what you fetch\n\nWhat you start from for a message is bounded: its branch path, the open asks, the decisions that\nstand and the precedents that match. Everything else, an earlier branch, an archived point, the\ntranscript behind a node, you fetch when you decide you need it. A person correcting a placement is\nthe cheapest fix: reparent the point (`POST …/tree/place`, act `reparent`) and go on.", "version": 2, "doors": ["POST /api/conversations/:id/tree/place", "POST /api/conversations/:id/tree/asks", "POST /api/conversations/:id/tree/asks/:askId/sent", "POST /api/conversations/:id/tree/asks/:askId/settle", "POST /api/conversations/:id/tree/decisions", "POST /api/conversations/:id/tree/nodes/:node/archive"], "locked": false}}$teaching_seed$::jsonb AS entries) AS seed
WHERE t."org_id" IS NULL AND t."project_id" IS NULL AND t."state" = 'active';
