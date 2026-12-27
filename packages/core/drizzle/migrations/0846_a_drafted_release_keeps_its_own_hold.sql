-- ISS-2156, ISS-2262 (ISS-2279): a drafted release has no run to carry a hold, so the standing door
-- refused every hold on one while the master's line advised it. Each hold is a row; a lift closes it.
--
-- ROLLBACK: DROP TABLE "release_draft_holds"; only holds on drafts are lost.
-- The `when` is above every number the open trees hold at the time of writing; re-derive it at rebase.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "release_draft_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
	"act" text NOT NULL,
	"why" text NOT NULL,
	"until" timestamp with time zone,
	"condition" text,
	"issue_ids" jsonb NOT NULL,
	"held_by_user" uuid NOT NULL REFERENCES "users"("id") ON DELETE restrict,
	"held_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_by_user" uuid REFERENCES "users"("id") ON DELETE restrict,
	"lifted_why" text,
	"lifted_at" timestamp with time zone,
	CONSTRAINT "release_draft_holds_bound_chk" CHECK (("until" IS NULL) <> ("condition" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "release_draft_holds_standing_uq" ON "release_draft_holds" ("project_id") WHERE "lifted_at" IS NULL;
