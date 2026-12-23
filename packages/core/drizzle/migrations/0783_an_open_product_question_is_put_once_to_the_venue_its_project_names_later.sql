-- ISS-1977 (criterion 3): an open product question delivered elsewhere (a direct message) is put again
-- to the decision venue its project names later, once per (question, venue). One row per put: the claim
-- is the insert, so a restart or a second core never posts it twice; `reached` stays null while the put
-- is in flight, and a put that reached nobody keeps its cause and its attempt count.
--
-- ROLLBACK: DROP TABLE "question_venue_redeliveries";

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "question_venue_redeliveries" (
	"question_id" uuid NOT NULL,
	"venue_key" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"reached" boolean,
	"outcome" jsonb,
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_venue_redeliveries_pk" PRIMARY KEY("question_id","venue_key")
);
--> statement-breakpoint
ALTER TABLE "question_venue_redeliveries" ADD CONSTRAINT "question_venue_redeliveries_question_id_agent_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."agent_questions"("id") ON DELETE cascade ON UPDATE no action;
