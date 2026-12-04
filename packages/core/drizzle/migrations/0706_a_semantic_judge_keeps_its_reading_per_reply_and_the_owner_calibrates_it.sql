-- ISS-1534 / ISS-1540 (REQ-117 BC-3, owner ruling 2026-12-04): a model-graded read of a room reply against
-- four tests (answer-first, only what the person needs, a visual when explaining, plain language) keeps one
-- row per reply it read (`support_semantic_verdicts`: a verdict and a short reason per test, never the
-- reply's words). The owner labels replies per test (`support_judge_labels`); the agreement of the judge
-- with those labels is computed and stored per run (`support_judge_calibrations`) and the owner accepts a
-- run by a recorded act: until the latest run is accepted the judge observes and warns and never reopens.
-- The daily bar row gains the `warned` stage (a judge finding repeated while uncalibrated). Three new
-- tables and one CHECK widened; no existing row changes.
--
-- ROLLBACK: DROP TABLE IF EXISTS "support_judge_calibrations", "support_judge_labels", "support_semantic_verdicts";
--   ALTER TABLE "support_reply_bar_days" DROP CONSTRAINT "support_reply_bar_days_stage_chk";
--   ALTER TABLE "support_reply_bar_days" ADD CONSTRAINT "support_reply_bar_days_stage_chk" CHECK ("stage" IN ('observed', 'reopened'));
--   (the rollback of the CHECK fails while a `warned` row exists: delete those rows first)

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "support_reply_bar_days" DROP CONSTRAINT IF EXISTS "support_reply_bar_days_stage_chk";--> statement-breakpoint
ALTER TABLE "support_reply_bar_days" ADD CONSTRAINT "support_reply_bar_days_stage_chk" CHECK ("stage" IN ('observed', 'warned', 'reopened'));--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_semantic_verdicts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "reply_action_id" uuid NOT NULL,
  "room" text NOT NULL,
  "replied_at" timestamp with time zone NOT NULL,
  "verdicts" jsonb NOT NULL,
  "model" text NOT NULL,
  "judged_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_semantic_verdicts_reply_uq" ON "support_semantic_verdicts" ("reply_action_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_semantic_verdicts_project_idx" ON "support_semantic_verdicts" ("project_id", "replied_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_judge_labels" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "reply_action_id" uuid NOT NULL,
  "test" text NOT NULL,
  "owner_verdict" text NOT NULL,
  "labelled_by" text NOT NULL,
  "labelled_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "support_judge_labels_test_chk" CHECK ("test" IN ('answer_first', 'only_what_needed', 'visual_when_explaining', 'plain_language')),
  CONSTRAINT "support_judge_labels_verdict_chk" CHECK ("owner_verdict" IN ('pass', 'fail'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_judge_labels_reply_test_uq" ON "support_judge_labels" ("reply_action_id", "test");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_judge_labels_project_idx" ON "support_judge_labels" ("project_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_judge_calibrations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "agreement" jsonb NOT NULL,
  "samples" integer NOT NULL,
  "computed_at" timestamp with time zone DEFAULT now() NOT NULL,
  "accepted_at" timestamp with time zone,
  "accepted_by" text,
  CONSTRAINT "support_judge_calibrations_accept_chk" CHECK (("accepted_at" IS NULL) = ("accepted_by" IS NULL))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_judge_calibrations_project_idx" ON "support_judge_calibrations" ("project_id", "computed_at");
