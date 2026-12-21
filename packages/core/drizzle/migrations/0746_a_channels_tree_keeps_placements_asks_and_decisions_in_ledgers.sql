-- ISS-2039 (REQ-143 BC-2, BC-3, BC-5, BC-6, BC-9): the channel receiver's argument tree and its three
-- ledgers. `conversation_nodes` holds the agent's own wording of each point (never a message's text) with
-- the transcript id it was born of and its visibility, derived from the room's shape; `conversation_placements`
-- is one act of one message at one revision, unique per (conversation, message, revision, ord), so a message
-- placed twice yields one node; `conversation_asks` holds a person's slot on a subject from before the
-- question is sent (one outstanding per person, project and subject); `conversation_decisions` keeps what a
-- person decided until a new decision of the right person supersedes it.
--
-- ROLLBACK: DROP TABLE IF EXISTS "conversation_decisions"; DROP TABLE IF EXISTS "conversation_asks";
-- DROP TABLE IF EXISTS "conversation_placements"; DROP TABLE IF EXISTS "conversation_nodes";
-- (the ledgers are new: roll back only before the first receiver channel places a message).

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"project_id" uuid,
	"kind" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"statement" text NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"parent_id" uuid,
	"visibility" text NOT NULL,
	"born_message_id" uuid NOT NULL,
	"last_touched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_nodes_kind_chk" CHECK ("kind" IN ('question', 'proposal', 'decision', 'wait', 'fact')),
	CONSTRAINT "conversation_nodes_state_chk" CHECK ("state" IN ('open', 'waiting', 'decided', 'closed', 'dropped')),
	CONSTRAINT "conversation_nodes_visibility_chk" CHECK ("visibility" IN ('private', 'group')),
	CONSTRAINT "conversation_nodes_not_own_parent_chk" CHECK ("parent_id" IS NULL OR "parent_id" <> "id")
);--> statement-breakpoint
ALTER TABLE "conversation_nodes" DROP CONSTRAINT IF EXISTS "conversation_nodes_conversation_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_nodes" ADD CONSTRAINT "conversation_nodes_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_nodes" DROP CONSTRAINT IF EXISTS "conversation_nodes_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_nodes" ADD CONSTRAINT "conversation_nodes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_nodes" DROP CONSTRAINT IF EXISTS "conversation_nodes_parent_id_conversation_nodes_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_nodes" ADD CONSTRAINT "conversation_nodes_parent_id_conversation_nodes_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."conversation_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_nodes" DROP CONSTRAINT IF EXISTS "conversation_nodes_born_message_id_conversation_messages_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_nodes" ADD CONSTRAINT "conversation_nodes_born_message_id_conversation_messages_id_fk" FOREIGN KEY ("born_message_id") REFERENCES "public"."conversation_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_nodes_conversation_state_idx" ON "conversation_nodes" USING btree ("conversation_id","state");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_nodes_project_idx" ON "conversation_nodes" USING btree ("project_id","visibility") WHERE project_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_nodes_parent_idx" ON "conversation_nodes" USING btree ("parent_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_placements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"ord" integer NOT NULL,
	"act" text NOT NULL,
	"node_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"placed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_placements_act_chk" CHECK ("act" IN ('open', 'attach', 'update', 'close', 'reparent')),
	CONSTRAINT "conversation_placements_revision_chk" CHECK ("revision" >= 1)
);--> statement-breakpoint
ALTER TABLE "conversation_placements" DROP CONSTRAINT IF EXISTS "conversation_placements_conversation_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_placements" ADD CONSTRAINT "conversation_placements_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_placements" DROP CONSTRAINT IF EXISTS "conversation_placements_message_id_conversation_messages_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_placements" ADD CONSTRAINT "conversation_placements_message_id_conversation_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."conversation_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_placements" DROP CONSTRAINT IF EXISTS "conversation_placements_node_id_conversation_nodes_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_placements" ADD CONSTRAINT "conversation_placements_node_id_conversation_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."conversation_nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_placements" DROP CONSTRAINT IF EXISTS "conversation_placements_placed_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_placements" ADD CONSTRAINT "conversation_placements_placed_by_users_id_fk" FOREIGN KEY ("placed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "conversation_placements_key_uq" ON "conversation_placements" USING btree ("conversation_id","message_id","revision","ord");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_placements_node_idx" ON "conversation_placements" USING btree ("node_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_asks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"person_key" text NOT NULL,
	"person_label" text,
	"subject" text NOT NULL,
	"subject_key" text NOT NULL,
	"statement" text NOT NULL,
	"node_id" uuid,
	"state" text DEFAULT 'reserved' NOT NULL,
	"visibility" text NOT NULL,
	"reserved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_message_id" uuid,
	"settled_at" timestamp with time zone,
	"settled_message_id" uuid,
	"reserved_by" uuid,
	CONSTRAINT "conversation_asks_state_chk" CHECK ("state" IN ('reserved', 'sent', 'answered', 'withdrawn', 'expired')),
	CONSTRAINT "conversation_asks_visibility_chk" CHECK ("visibility" IN ('private', 'group')),
	CONSTRAINT "conversation_asks_settled_chk" CHECK (("state" IN ('reserved', 'sent')) = ("settled_at" IS NULL))
);--> statement-breakpoint
ALTER TABLE "conversation_asks" DROP CONSTRAINT IF EXISTS "conversation_asks_conversation_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_asks" ADD CONSTRAINT "conversation_asks_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_asks" DROP CONSTRAINT IF EXISTS "conversation_asks_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_asks" ADD CONSTRAINT "conversation_asks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_asks" DROP CONSTRAINT IF EXISTS "conversation_asks_node_id_conversation_nodes_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_asks" ADD CONSTRAINT "conversation_asks_node_id_conversation_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."conversation_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_asks" DROP CONSTRAINT IF EXISTS "conversation_asks_sent_message_id_conversation_messages_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_asks" ADD CONSTRAINT "conversation_asks_sent_message_id_conversation_messages_id_fk" FOREIGN KEY ("sent_message_id") REFERENCES "public"."conversation_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_asks" DROP CONSTRAINT IF EXISTS "conversation_asks_settled_message_id_conversation_messages_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_asks" ADD CONSTRAINT "conversation_asks_settled_message_id_conversation_messages_id_fk" FOREIGN KEY ("settled_message_id") REFERENCES "public"."conversation_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_asks" DROP CONSTRAINT IF EXISTS "conversation_asks_reserved_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_asks" ADD CONSTRAINT "conversation_asks_reserved_by_users_id_fk" FOREIGN KEY ("reserved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "conversation_asks_outstanding_uq" ON "conversation_asks" USING btree ("person_key","project_id","subject_key") WHERE state IN ('reserved', 'sent');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_asks_conversation_idx" ON "conversation_asks" USING btree ("conversation_id","state");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"scope" text DEFAULT 'project' NOT NULL,
	"scope_key" text NOT NULL,
	"subject" text NOT NULL,
	"subject_key" text NOT NULL,
	"statement" text NOT NULL,
	"conditions" text,
	"decided_by_key" text NOT NULL,
	"decided_by_label" text,
	"decided_by_user_id" uuid,
	"evidence" uuid[] NOT NULL,
	"node_id" uuid,
	"state" text DEFAULT 'effective' NOT NULL,
	"visibility" text NOT NULL,
	"superseded_by" uuid,
	"superseded_at" timestamp with time zone,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_decisions_state_chk" CHECK ("state" IN ('effective', 'superseded')),
	CONSTRAINT "conversation_decisions_visibility_chk" CHECK ("visibility" IN ('private', 'group')),
	CONSTRAINT "conversation_decisions_evidence_chk" CHECK (cardinality("evidence") >= 1),
	CONSTRAINT "conversation_decisions_superseded_chk" CHECK (("state" = 'superseded') = ("superseded_at" IS NOT NULL))
);--> statement-breakpoint
ALTER TABLE "conversation_decisions" DROP CONSTRAINT IF EXISTS "conversation_decisions_conversation_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_decisions" DROP CONSTRAINT IF EXISTS "conversation_decisions_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_decisions" DROP CONSTRAINT IF EXISTS "conversation_decisions_decided_by_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_decisions" DROP CONSTRAINT IF EXISTS "conversation_decisions_node_id_conversation_nodes_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_node_id_conversation_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."conversation_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_decisions" DROP CONSTRAINT IF EXISTS "conversation_decisions_superseded_by_conversation_decisions_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_superseded_by_conversation_decisions_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."conversation_decisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_decisions" DROP CONSTRAINT IF EXISTS "conversation_decisions_recorded_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "conversation_decisions" ADD CONSTRAINT "conversation_decisions_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "conversation_decisions_effective_uq" ON "conversation_decisions" USING btree ("project_id","scope_key","subject_key") WHERE state = 'effective';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_decisions_conversation_idx" ON "conversation_decisions" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_decisions_node_idx" ON "conversation_decisions" USING btree ("node_id") WHERE node_id IS NOT NULL;
