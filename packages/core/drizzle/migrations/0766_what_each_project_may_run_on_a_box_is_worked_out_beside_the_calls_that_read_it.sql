-- ISS-1994 (REQ-137 BC-7): the slots a box gives each project, lent ones included, are worked out by
-- core's own timer and kept here, so a run declaration reads one row. A box with no row has none
-- worked out yet; the first tick after the deploy writes each. ROLLBACK: DROP TABLE "box_slots".
CREATE TABLE "box_slots" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"answer" jsonb NOT NULL,
	"worked_out_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "box_slots" ADD CONSTRAINT "box_slots_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;
