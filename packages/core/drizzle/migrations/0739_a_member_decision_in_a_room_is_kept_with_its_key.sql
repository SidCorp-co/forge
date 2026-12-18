-- ISS-1885 (REQ-128, roto 2026-12-18): what a member decides in a room is kept with a stable key on the
-- feedback or issue it is about, so the plan, build and judge of the issues it became read the recorded
-- answer instead of asking again. Insert-only; a reconsideration is a row naming the one it supersedes.
--
-- ROLLBACK: DROP TABLE "support_room_decisions"; the decisions it holds are not recoverable.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "support_room_decisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL,
  "feedback_id" uuid,
  "issue_id" uuid,
  "key" text NOT NULL,
  "value" text NOT NULL,
  "decided_by" text NOT NULL,
  "message_ref" text,
  "supersedes_id" uuid,
  "changed" text,
  "recorded_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "support_room_decisions_one_item_chk" CHECK (("feedback_id" IS NULL) <> ("issue_id" IS NULL))
);--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_feedback_id_feedback_id_fk" FOREIGN KEY ("feedback_id") REFERENCES "public"."feedback"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_room_decisions" ADD CONSTRAINT "support_room_decisions_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_room_decisions_item_idx" ON "support_room_decisions" USING btree ("feedback_id","issue_id","key");
