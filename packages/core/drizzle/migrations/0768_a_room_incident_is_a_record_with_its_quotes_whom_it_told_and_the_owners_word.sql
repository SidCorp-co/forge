-- ISS-2046 (REQ-138): a room incident, the moment a person in a bound room was let down by the agent:
-- the lines that show it, what the agent posted while paused, whom of the owners was told, and the
-- owner's word that ends it. One row per message that said it, or per first ask of a repeated question.
-- ROLLBACK: DROP TABLE IF EXISTS "support_room_incidents" (the records are lost; nothing else references them).
CREATE TABLE IF NOT EXISTS "support_room_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"binding_id" uuid NOT NULL,
	"rid" text NOT NULL,
	"thread" text NOT NULL,
	"signal" text NOT NULL,
	"subject_key" text NOT NULL,
	"quotes" jsonb NOT NULL,
	"agent_posts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"posts_anyway" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'standing' NOT NULL,
	"thread_link" text,
	"owners_told" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"posts_told" integer DEFAULT 0 NOT NULL,
	"told_in_chat_at" timestamp with time zone,
	"word" text,
	"word_by" uuid,
	"word_message_id" text,
	"resumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_room_incidents_signal_chk" CHECK ("support_room_incidents"."signal" IN ('answer_already_given', 'complaint', 'question_repeated')),
	CONSTRAINT "support_room_incidents_state_chk" CHECK ("support_room_incidents"."state" IN ('standing', 'resumed'))
);
--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD CONSTRAINT "support_room_incidents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD CONSTRAINT "support_room_incidents_room_id_support_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."support_rooms"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "support_room_incidents" ADD CONSTRAINT "support_room_incidents_word_by_users_id_fk" FOREIGN KEY ("word_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_room_incidents_subject_uq" ON "support_room_incidents" USING btree ("rid","signal","subject_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_room_incidents_standing_idx" ON "support_room_incidents" USING btree ("project_id","created_at") WHERE state = 'standing';
