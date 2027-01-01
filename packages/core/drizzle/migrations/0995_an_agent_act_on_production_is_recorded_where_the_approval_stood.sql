-- ISS-2418 c2: core forces no person's approval on a production act (owner 2027-01-01, "ghi lại
-- activity là được"), so every agent act on a production resource is recorded instead: who, which
-- credential (its token id), which act on which resource through which door, and when. The project's
-- activity feed reads it. No value is ever stored here.
--
-- ROLLBACK: DROP TABLE "production_acts";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "production_acts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "at" timestamp with time zone DEFAULT now() NOT NULL,
  "actor_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "agency" text NOT NULL,
  "token_id" uuid,
  "seat" text,
  "run_id" text,
  "act" text NOT NULL,
  "door" text NOT NULL,
  "resource_kind" text NOT NULL,
  "resource_name" text,
  "tier" text NOT NULL,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  CONSTRAINT "production_acts_act_chk" CHECK ("act" IN ('read', 'write', 'configure')),
  CONSTRAINT "production_acts_tier_chk" CHECK ("tier" IN ('sandbox', 'development', 'staging', 'production')),
  CONSTRAINT "production_acts_agency_chk" CHECK ("agency" IN ('human', 'agent'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_acts_project_idx" ON "production_acts" ("project_id", "at");
