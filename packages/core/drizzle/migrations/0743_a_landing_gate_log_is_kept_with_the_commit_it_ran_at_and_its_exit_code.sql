-- ISS-1993 (REQ-137 BC-5): the log of the landing gate, kept with the commit it ran at and the exit
-- code its last line, `GATE_EXIT=<code>`, names, so the merge mark can ask for a log ending
-- GATE_EXIT=0 at the landed commit (`issues/gate-log.ts`). Insert-only.
--
-- ROLLBACK: DROP TABLE "issue_gate_logs"; the logs it holds are not recoverable.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "issue_gate_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "issue_id" uuid NOT NULL,
  "head_sha" text NOT NULL,
  "exit_code" integer NOT NULL,
  "log_tail" text NOT NULL,
  "run_session_id" uuid,
  "recorded_by" uuid NOT NULL,
  "recorded_agency" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "issue_gate_logs_head_chk" CHECK ("head_sha" ~ '^[0-9a-f]{40}$'),
  CONSTRAINT "issue_gate_logs_exit_chk" CHECK ("exit_code" >= 0)
);--> statement-breakpoint
ALTER TABLE "issue_gate_logs" ADD CONSTRAINT "issue_gate_logs_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_gate_logs" ADD CONSTRAINT "issue_gate_logs_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_gate_logs_issue_idx" ON "issue_gate_logs" USING btree ("issue_id","head_sha");
