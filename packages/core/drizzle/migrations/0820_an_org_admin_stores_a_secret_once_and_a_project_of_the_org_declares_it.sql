-- ISS-2315 (REQ-155): a secret shared by several projects was copied into each. An org admin now
-- stores it once (org_secrets), a project of the org declares it (org_secret_declarations, no value),
-- and every change to it is one row of org_secret_events. Nothing held before is moved or read.
--
-- ROLLBACK: DROP TABLE "org_secret_events", "org_secret_declarations", "org_secrets";
-- The `when` is 0824's, allotted across the builders running at once; re-derive it with `node scripts/check-migration-order.mjs` at rebase.
CREATE TABLE "org_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
	"scope" text NOT NULL,
	"name" text NOT NULL,
	"value_enc" bytea NOT NULL,
	"fingerprint" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid REFERENCES "users"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_secrets_scope_chk" CHECK ("org_secrets"."scope" ~ '^[a-z][a-z0-9-]{0,62}$'),
	CONSTRAINT "org_secrets_name_chk" CHECK ("org_secrets"."name" ~ '^[a-z][a-z0-9-]{0,62}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "org_secrets_ref_uq" ON "org_secrets" USING btree ("org_id","scope","name");
--> statement-breakpoint
CREATE TABLE "org_secret_declarations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
	"org_secret_id" uuid NOT NULL REFERENCES "org_secrets"("id") ON DELETE cascade,
	"declared_by" uuid REFERENCES "users"("id") ON DELETE set null,
	"declared_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "org_secret_declarations_uq" ON "org_secret_declarations" USING btree ("project_id","org_secret_id");
--> statement-breakpoint
CREATE INDEX "org_secret_declarations_secret_idx" ON "org_secret_declarations" USING btree ("org_secret_id");
--> statement-breakpoint
CREATE TABLE "org_secret_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
	"ref" text NOT NULL,
	"act" text NOT NULL,
	"actor_id" uuid REFERENCES "users"("id") ON DELETE set null,
	"actor_token_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_secret_events_act_chk" CHECK ("org_secret_events"."act" IN ('created', 'updated', 'deleted'))
);
--> statement-breakpoint
CREATE INDEX "org_secret_events_org_idx" ON "org_secret_events" USING btree ("org_id","at");
