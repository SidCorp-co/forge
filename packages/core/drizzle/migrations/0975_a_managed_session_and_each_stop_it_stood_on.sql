-- ISS-2408: an adopted session is watched or, opted in on its box, managed; each dialog or stall a box
-- saw stand, and each act it took, is kept so a window that closed can still be read.
--
-- ROLLBACK: DROP TABLE "session_stops"; drop the two columns and put the state check back without
-- 'stalled', which needs no adopted session reading it.
-- The `when` is taken from `node scripts/check-migration-order.mjs`; re-derive it at rebase.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "adopted_sessions" ADD COLUMN "level" text NOT NULL DEFAULT 'watch';--> statement-breakpoint
ALTER TABLE "adopted_sessions" ADD COLUMN "holder" text;--> statement-breakpoint
ALTER TABLE "adopted_sessions" ADD CONSTRAINT "adopted_sessions_level_chk" CHECK ("level" IN ('watch', 'managed'));--> statement-breakpoint
ALTER TABLE "adopted_sessions" DROP CONSTRAINT IF EXISTS "adopted_sessions_state_chk";--> statement-breakpoint
ALTER TABLE "adopted_sessions" ADD CONSTRAINT "adopted_sessions_state_chk" CHECK ("state" IN ('alive', 'waiting_prompt', 'stuck', 'stalled', 'gone', 'released'));--> statement-breakpoint
CREATE TABLE "session_stops" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE CASCADE,
  "session_name" text NOT NULL,
  "record" text NOT NULL,
  "kind" text,
  "text" text NOT NULL,
  "options" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "first_seen_at" timestamp with time zone NOT NULL,
  "cleared_at" timestamp with time zone,
  "case_id" uuid REFERENCES "cases"("id") ON DELETE SET NULL,
  "alert_error" text,
  CONSTRAINT "session_stops_episode_uq" UNIQUE("device_id", "session_name", "record", "first_seen_at"),
  CONSTRAINT "session_stops_record_chk" CHECK ("record" IN ('stop', 'restarted', 'restart_failed', 'answered')),
  CONSTRAINT "session_stops_kind_chk" CHECK (("record" = 'stop') = ("kind" IS NOT NULL) AND ("kind" IS NULL OR "kind" IN ('dialog', 'permission', 'development_channels', 'account_switch', 'login_required', 'auto_continue_stopped', 'usage_limit')))
);
