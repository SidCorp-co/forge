-- ISS-1693: an agent calls the capability check before it says a resource is missing or asks a person for
-- one, and a call that finds Forge already held what it asked for is counted here, per project, day and
-- kind, so the fall of those asks can be read. One row holds the count only: no words of the ask, no value.
--
-- ROLLBACK: DROP TABLE IF EXISTS "capability_held_asks"; only the counts are lost, nothing reads them to decide.

CREATE TABLE IF NOT EXISTS "capability_held_asks" (
	"project_id" uuid NOT NULL,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	"asks" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capability_held_asks_project_id_day_kind_pk" PRIMARY KEY("project_id","day","kind"),
	CONSTRAINT "capability_held_asks_kind_chk" CHECK ("kind" IN ('account', 'browser', 'key', 'environment', 'other')),
	CONSTRAINT "capability_held_asks_asks_chk" CHECK ("asks" >= 1)
);--> statement-breakpoint
ALTER TABLE "capability_held_asks" DROP CONSTRAINT IF EXISTS "capability_held_asks_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "capability_held_asks" ADD CONSTRAINT "capability_held_asks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
