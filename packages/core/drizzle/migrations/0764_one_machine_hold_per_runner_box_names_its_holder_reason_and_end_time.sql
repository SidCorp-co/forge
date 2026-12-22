-- ISS-1995 (REQ-137 BC-8): one machine-hold table for every project. A hold is keyed by the runner
-- box, so a box carries at most one; an expired row is freed on read, never by a sweep.
CREATE TABLE "machine_holds" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"holder_project_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "machine_holds" ADD CONSTRAINT "machine_holds_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machine_holds" ADD CONSTRAINT "machine_holds_holder_project_id_projects_id_fk" FOREIGN KEY ("holder_project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
