-- ISS-1638 (REQ-122 BC-11..15): a live criterion no longer holds a close; it is a watch stored on the
-- issue, settled by what Forge already logs. Purely additive: one new table, no existing row touched.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "issue_watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issue_id" uuid NOT NULL,
	"criterion" integer,
	"source" text NOT NULL,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expected_pattern" text NOT NULL,
	"bad_pattern" text NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"evidence" jsonb,
	"settled_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_watches_source_chk" CHECK ("issue_watches"."source" IN ('support_actions', 'room_turns', 'agent_session_events', 'sentry', 'app_logs', 'metrics')),
	CONSTRAINT "issue_watches_status_chk" CHECK ("issue_watches"."status" IN ('open', 'passed', 'tripped', 'unwitnessed')),
	CONSTRAINT "issue_watches_settled_chk" CHECK (("issue_watches"."status" = 'open') = ("issue_watches"."settled_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "issue_watches" ADD CONSTRAINT "issue_watches_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_watches" ADD CONSTRAINT "issue_watches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_watches_issue_idx" ON "issue_watches" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "issue_watches_open_idx" ON "issue_watches" USING btree ("deadline") WHERE status = 'open';
