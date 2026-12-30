-- ISS-2283: an issue watch reads a connected platform's workflow run log (source `workflow_runs`, a
-- SidCorp Auto workflow's runs and steps), and keeps why its source could not be read, so a deadline
-- reached on an unreadable log says why rather than "nothing observed". Additive: the source check
-- takes one more value and a nullable column is added; no existing row changes.
--
-- ROLLBACK: drop "unread_reason"; restore the check without 'workflow_runs' once no row holds it.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "issue_watches" DROP CONSTRAINT "issue_watches_source_chk";--> statement-breakpoint
ALTER TABLE "issue_watches" ADD CONSTRAINT "issue_watches_source_chk" CHECK ("issue_watches"."source" IN ('support_actions', 'room_turns', 'agent_session_events', 'workflow_runs', 'sentry', 'app_logs', 'metrics'));--> statement-breakpoint
ALTER TABLE "issue_watches" ADD COLUMN "unread_reason" text;
