-- A client seat (REQ-123): a customer of a project reads their own requests there and holds no role.
CREATE TABLE "client_seats" (
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "granted_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "client_seats_user_id_project_id_pk" PRIMARY KEY("user_id","project_id")
);
--> statement-breakpoint
CREATE INDEX "client_seats_project_id_idx" ON "client_seats" USING btree ("project_id");
