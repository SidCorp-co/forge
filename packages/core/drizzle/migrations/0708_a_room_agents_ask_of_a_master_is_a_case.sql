-- ISS-1536 phase 5 (REQ-110). A room agent's ask of a master is a case: `ask_master` leaves with the
-- table that held its asks, `support_master_asks`, and the outbox event that woke the master for one,
-- `support.masterAsked`.
--
-- An ask still waiting on a master (no answer, asked in the last day: the window the unanswered-ask
-- sweep read) is a person's need the case record can hold, so it is carried into one case waiting on
-- the project's master, seated as the agent's own cases are (room agent, master, owner, asker), its
-- one message the question and the thread it came from. The master finds it in the cases waiting on
-- it, as any other. An ask older than that, or answered, is history; it leaves with the table.
--
-- `support.masterAsked` rows and its type row leave the registry that `pipeline_outbox.type`
-- references. A delivery job still waiting to run for one would be delivered to a consumer that no
-- longer exists: where one does, the deploy aborts naming how many, rather than retiring a type
-- something may yet deliver.
--
-- ROLLBACK: INSERT INTO "outbox_event_types" ("type") VALUES ('support.masterAsked');
--           the table (0656, 0694) is recreated empty:
--           CREATE TABLE "support_master_asks" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
--             "room_id" uuid NOT NULL REFERENCES "support_rooms"("id") ON DELETE CASCADE,
--             "thread" text NOT NULL, "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
--             "session_id" uuid, "turn_id" uuid, "question" text NOT NULL,
--             "asked_at" timestamp with time zone DEFAULT now() NOT NULL, "answer" text,
--             "answered_at" timestamp with time zone, "answered_by" uuid,
--             "opens_case" boolean NOT NULL DEFAULT false,
--             CONSTRAINT "support_master_asks_answered_chk" CHECK (("answer" IS NULL) = ("answered_at" IS NULL)));
--           (the asks it held are not restored; the cases carried from them stay cases)

DO $$
DECLARE
  waiting bigint := 0;
BEGIN
  IF to_regclass('pgboss_v12.job') IS NOT NULL THEN
    EXECUTE $q$SELECT count(*) FROM pgboss_v12.job
                WHERE data->>'type' = 'support.masterAsked'
                  AND state::text IN ('created', 'retry', 'active')$q$
       INTO waiting;
  END IF;
  IF waiting > 0 THEN
    RAISE EXCEPTION 'OUTBOX_TYPE_STILL_DELIVERED: % pg-boss job(s) still wait to deliver a support.masterAsked event, which no consumer reads since ISS-1536; cancel each (UPDATE pgboss_v12.job SET state = ''cancelled'' WHERE data->>''type'' = ''support.masterAsked'' AND state IN (''created'', ''retry'', ''active'')) once you have read what it carries, then deploy again.', waiting;
  END IF;
END $$;--> statement-breakpoint
CREATE TEMP TABLE "_asks_into_cases" ON COMMIT DROP AS
  SELECT gen_random_uuid() AS case_id, a.project_id, a.question, a.thread, r.rid, a.asked_at
    FROM "support_master_asks" a
    JOIN "support_rooms" r ON r.id = a.room_id
   WHERE a.answered_at IS NULL AND a.asked_at > now() - interval '24 hours';--> statement-breakpoint
INSERT INTO "cases" ("id", "project_id", "title", "state", "waiting_on_role", "waiting_on_project_id", "opened_by_role", "last_seq", "created_at", "updated_at")
  SELECT case_id, project_id, left(question, 200), 'waiting', 'master', project_id, 'room_agent', 1, asked_at, asked_at
    FROM "_asks_into_cases";--> statement-breakpoint
INSERT INTO "case_participants" ("case_id", "role", "project_id")
  SELECT c.case_id, seat.role, c.project_id
    FROM "_asks_into_cases" c
   CROSS JOIN (VALUES ('room_agent'), ('master'), ('owner'), ('asker')) AS seat(role);--> statement-breakpoint
INSERT INTO "case_messages" ("case_id", "seq", "author_role", "author_project_id", "move", "body", "created_at")
  SELECT case_id, 1, 'room_agent', project_id, 'wait',
         left('In thread ' || thread || ' of room ' || rid || ': ' || question, 8000), asked_at
    FROM "_asks_into_cases";--> statement-breakpoint
DELETE FROM "pipeline_outbox" WHERE "type" = 'support.masterAsked';--> statement-breakpoint
DELETE FROM "outbox_event_types" WHERE "type" = 'support.masterAsked';--> statement-breakpoint
DROP TABLE IF EXISTS "support_master_asks";
