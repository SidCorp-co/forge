-- ISS-1743: the beta port copies a forge-beta issue's comments and files onto its dev item, once each.
-- beta_port_copies holds one row per beta comment or file copied (`kind`, `beta_row_id`, the beta issue
-- it belongs to and the dev project). The unique index on (kind, beta_row_id) is what keeps the next fire
-- from copying the same row again; a row not yet written here is the one that fire copies.
--
-- ROLLBACK: DROP TABLE IF EXISTS "beta_port_copies"; the next fire copies every beta comment and file
-- again onto its dev item, so only roll back before any copy has been written, or after deleting the
-- copied rows from the dev side by hand.

CREATE TABLE IF NOT EXISTS "beta_port_copies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"beta_issue_id" text NOT NULL,
	"beta_row_id" text NOT NULL,
	"kind" text NOT NULL,
	"dev_project_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "beta_port_copies_kind_chk" CHECK ("kind" IN ('comment', 'attachment'))
);--> statement-breakpoint
ALTER TABLE "beta_port_copies" DROP CONSTRAINT IF EXISTS "beta_port_copies_dev_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "beta_port_copies" ADD CONSTRAINT "beta_port_copies_dev_project_id_projects_id_fk" FOREIGN KEY ("dev_project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "beta_port_copies_row_uq" ON "beta_port_copies" USING btree ("kind","beta_row_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "beta_port_copies_issue_idx" ON "beta_port_copies" USING btree ("beta_issue_id");
