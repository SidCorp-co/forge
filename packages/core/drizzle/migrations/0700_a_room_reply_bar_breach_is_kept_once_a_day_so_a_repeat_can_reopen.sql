-- ISS-1540 (REQ-117 BC-3): the daily run of the reply bars and the case counts keeps one row per
-- project, room, rule and day a bar was broken. The first breach is recorded and shown (`observed`); a
-- repeat of the same room and rule inside fourteen days reopens the owning issue (`reopened`, with the
-- issues it sent back). The unique day makes a rerun of the same day a no-op. One new table.
--
-- ROLLBACK: DROP TABLE IF EXISTS "support_reply_bar_days";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_reply_bar_days" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "room" text NOT NULL,
  "rule" text NOT NULL,
  "day" date NOT NULL,
  "detail" text NOT NULL,
  "stage" text NOT NULL,
  "reopened" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "support_reply_bar_days_stage_chk" CHECK ("stage" IN ('observed', 'reopened'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_reply_bar_days_day_uq" ON "support_reply_bar_days" ("project_id", "room", "rule", "day");
