-- ISS-1632 (REQ-122 BC-2): the work lines a master's last nudge was composed over are kept per project
-- and digest, so a nudge after a core restart or from a second process is still a delta, never the whole
-- standing text; first_seen_at also bounds how long an unstarted nudge is retried.
--
-- ROLLBACK: DROP TABLE master_work_seen;

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "master_work_seen" (
	"project_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"lines" jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "master_work_seen_project_id_digest_pk" PRIMARY KEY("project_id","digest")
);--> statement-breakpoint
ALTER TABLE "master_work_seen" ADD CONSTRAINT "master_work_seen_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "master_work_seen_project_seen_idx" ON "master_work_seen" USING btree ("project_id","first_seen_at");
