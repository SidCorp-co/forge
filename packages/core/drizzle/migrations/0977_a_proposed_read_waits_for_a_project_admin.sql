-- A production read proposed for a chat binding, held until a project admin decides it (ISS-2095 c64).
--
-- ROLLBACK: DROP TABLE "support_read_proposals";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "support_read_proposals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "binding_id" uuid NOT NULL REFERENCES "integration_bindings"("id") ON DELETE CASCADE,
  "read" jsonb NOT NULL,
  "reason" text NOT NULL,
  "status" text DEFAULT 'proposed' NOT NULL
    CONSTRAINT "support_read_proposals_status_chk" CHECK ("status" IN ('proposed', 'approved', 'rejected')),
  "proposed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "decided_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "decision_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX "support_read_proposals_project_idx" ON "support_read_proposals" ("project_id", "created_at");
