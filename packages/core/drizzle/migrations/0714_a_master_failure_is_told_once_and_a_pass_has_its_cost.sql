-- ISS-1639 (REQ-122 criteria 1-7). Four tables, none carrying data from before.
--
-- master_stand_downs: the owner's stand-down of a project's master as the box ledger holds it (who,
-- when, why), kept by the verdict sweep so a replacement asked of a stood-down project is refused
-- naming it; one row per project, gone when a sweep reads the project proceeding.
--
-- master_failures: a master whose pane is gone, whose `forge` server dropped or whose login ran out,
-- one open row per (project, box, kind) so the owner is told once per failure; `told_at` is when the
-- owner was, `cleared_at` when the master served again, `woken_at` when the re-login woke it.
--
-- master_pass_costs: what a closed pass used (its tokens, weighed), the day it ended and whether it
-- was costly and did nothing. master_pass_guard() freezes a closed pass, so the cost is a row beside it.
--
-- master_token_days: the one line a day the owner is told for a project, told once.
--
-- ROLLBACK: DROP TABLE IF EXISTS "master_token_days", "master_pass_costs", "master_failures", "master_stand_downs";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "master_stand_downs" (
  "project_id" uuid PRIMARY KEY NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "device_id" uuid REFERENCES "devices"("id") ON DELETE SET NULL,
  "stood_down_by" text NOT NULL,
  "stood_down_at" timestamp with time zone NOT NULL,
  "why" text,
  "seen_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "master_failures" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE CASCADE,
  "session_id" uuid REFERENCES "agent_sessions"("id") ON DELETE SET NULL,
  "kind" text NOT NULL,
  "detail" text NOT NULL,
  "detected_at" timestamp with time zone DEFAULT now() NOT NULL,
  "told_at" timestamp with time zone,
  "cleared_at" timestamp with time zone,
  "woken_at" timestamp with time zone,
  CONSTRAINT "master_failures_kind_chk" CHECK ("kind" IN ('pane_dead', 'mcp_disconnected', 'login_expired')),
  CONSTRAINT "master_failures_told_after_detected_chk" CHECK ("told_at" IS NULL OR "told_at" >= "detected_at")
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "master_failures_one_open_uq" ON "master_failures" ("project_id", "device_id", "kind") WHERE "cleared_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "master_failures_device_open_idx" ON "master_failures" ("device_id") WHERE "cleared_at" IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "master_pass_costs" (
  "pass_id" uuid PRIMARY KEY NOT NULL REFERENCES "master_passes"("id") ON DELETE CASCADE,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "tokens_input" bigint NOT NULL,
  "tokens_output" bigint NOT NULL,
  "tokens_cache_read" bigint NOT NULL,
  "tokens_cache_creation" bigint NOT NULL,
  "weighed" bigint NOT NULL,
  "did_nothing" boolean NOT NULL,
  "costly" boolean NOT NULL,
  CONSTRAINT "master_pass_costs_nonneg_chk" CHECK ("tokens_input" >= 0 AND "tokens_output" >= 0 AND "tokens_cache_read" >= 0 AND "tokens_cache_creation" >= 0 AND "weighed" >= 0)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "master_pass_costs_project_day_idx" ON "master_pass_costs" ("project_id", "day");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "master_token_days" (
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "told_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("project_id", "day")
);
