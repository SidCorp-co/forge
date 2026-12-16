-- ISS-1855 (REQ-130 BC-4): the record an agent writes the moment it takes an owner's ask, with who
-- carries it, when it falls due, what it waits on and the last word on it. The owner's daily summary
-- reads it; no other table references it.
-- ROLLBACK: DROP TABLE IF EXISTS "support_owner_asks" (the records are lost; nothing else references them).
CREATE TABLE IF NOT EXISTS "support_owner_asks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"asked_by" text NOT NULL,
	"source" text,
	"what" text NOT NULL,
	"carried_by" text NOT NULL,
	"taken_by" uuid,
	"due_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"waits_on" text,
	"issue_id" uuid,
	"note" text,
	"last_update_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_owner_asks_status_chk" CHECK ("support_owner_asks"."status" IN ('open', 'done', 'dropped'))
);
--> statement-breakpoint
ALTER TABLE "support_owner_asks" ADD CONSTRAINT "support_owner_asks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "support_owner_asks" ADD CONSTRAINT "support_owner_asks_taken_by_users_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "support_owner_asks" ADD CONSTRAINT "support_owner_asks_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_owner_asks_open_idx" ON "support_owner_asks" USING btree ("project_id","due_at") WHERE status = 'open';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_owner_asks_project_created_idx" ON "support_owner_asks" USING btree ("project_id","created_at");
