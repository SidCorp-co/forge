CREATE TABLE "token_exposure_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
	"act" text NOT NULL,
	"result" text NOT NULL,
	"prefix" text NOT NULL,
	"actor_id" uuid REFERENCES "users"("id") ON DELETE set null,
	"token_id" uuid,
	"account_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "token_exposure_events_act_chk" CHECK ("act" IN ('lookup', 'revoke')),
	CONSTRAINT "token_exposure_events_result_chk" CHECK ("result" IN ('found', 'revoked', 'already_revoked', 'no_match', 'ambiguous'))
);
--> statement-breakpoint
CREATE INDEX "token_exposure_events_org_idx" ON "token_exposure_events" ("org_id","at");
