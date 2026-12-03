-- ISS-1536 phase 1 (REQ-110): the case conversation record. A case is one need, talked through
-- inside Forge by the seats it names (the asking person through the room agent, the room agent, the
-- project master, the owner, another project's master): `cases` holds the need and its state (open,
-- waiting on one named seat, resolved with its outcome) and its follow-up time, `case_participants`
-- its seats, `case_messages` its ordered log. Three new tables; nothing existing changes.
--
-- ROLLBACK: DROP TABLE IF EXISTS "case_messages"; DROP TABLE IF EXISTS "case_participants"; DROP TABLE IF EXISTS "cases";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cases" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "state" text DEFAULT 'open' NOT NULL,
  "waiting_on_role" text,
  "waiting_on_project_id" uuid REFERENCES "projects"("id") ON DELETE CASCADE,
  "follow_up_at" timestamp with time zone,
  "outcome" text,
  "resolved_at" timestamp with time zone,
  "opened_by_role" text NOT NULL,
  "last_seq" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "cases_state_chk" CHECK ("state" IN ('open', 'waiting', 'resolved')),
  CONSTRAINT "cases_waiting_chk" CHECK (("state" = 'waiting') = ("waiting_on_role" IS NOT NULL AND "waiting_on_project_id" IS NOT NULL) AND ("waiting_on_role" IS NULL) = ("waiting_on_project_id" IS NULL)),
  CONSTRAINT "cases_resolved_chk" CHECK (("state" = 'resolved') = ("outcome" IS NOT NULL AND "resolved_at" IS NOT NULL) AND ("state" <> 'resolved' OR "follow_up_at" IS NULL))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cases_project_state_idx" ON "cases" ("project_id", "state", "updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cases_follow_up_idx" ON "cases" ("follow_up_at") WHERE follow_up_at IS NOT NULL AND state <> 'resolved';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_participants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "case_id" uuid NOT NULL REFERENCES "cases"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "joined_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "case_participants_role_chk" CHECK ("role" IN ('asker', 'room_agent', 'master', 'owner', 'peer_master'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "case_participants_seat_uq" ON "case_participants" ("case_id", "role", "project_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "case_id" uuid NOT NULL REFERENCES "cases"("id") ON DELETE CASCADE,
  "seq" integer NOT NULL,
  "author_role" text NOT NULL,
  "author_project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "author_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "move" text NOT NULL,
  "body" text NOT NULL,
  "options" jsonb,
  "recommendation" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "case_messages_move_chk" CHECK ("move" IN ('say', 'wait', 'resolve'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "case_messages_seq_uq" ON "case_messages" ("case_id", "seq");
