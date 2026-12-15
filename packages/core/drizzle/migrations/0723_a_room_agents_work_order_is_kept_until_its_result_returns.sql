-- ISS-1785 (REQ-128 BC-1/BC-2): a room agent orders work of its project's hands. `support_work_orders` is
-- the ledger: one row per member message and project, held under a lease by the pane or pipeline run that
-- claimed it and settled only by a result handed back to its thread, so a replaced session resumes the
-- order from the original message. outbox_event_types takes `workOrder.filed`, the event the order is
-- written under in the room's own transaction and the master-wake consumer reads.
--
-- ROLLBACK: DROP TABLE IF EXISTS "support_work_orders"; DELETE FROM outbox_event_types WHERE type = 'workOrder.filed';
-- (once no outbox row holds it). Orders open at the rollback are dropped with the table, so roll back only
-- before the first order is filed.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_work_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"thread" text NOT NULL,
	"message_id" text NOT NULL,
	"message_text" text NOT NULL,
	"asker_key" text,
	"asker_label" text,
	"work" text NOT NULL,
	"issue_id" uuid,
	"status" text DEFAULT 'filed' NOT NULL,
	"claimed_by" uuid,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"checkpoint" text,
	"result" text,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_work_orders_status_chk" CHECK ("status" IN ('filed', 'claimed', 'done', 'failed', 'declined'))
);--> statement-breakpoint
ALTER TABLE "support_work_orders" DROP CONSTRAINT IF EXISTS "support_work_orders_room_id_support_rooms_id_fk";--> statement-breakpoint
ALTER TABLE "support_work_orders" ADD CONSTRAINT "support_work_orders_room_id_support_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."support_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_work_orders" DROP CONSTRAINT IF EXISTS "support_work_orders_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "support_work_orders" ADD CONSTRAINT "support_work_orders_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_work_orders" DROP CONSTRAINT IF EXISTS "support_work_orders_issue_id_issues_id_fk";--> statement-breakpoint
ALTER TABLE "support_work_orders" ADD CONSTRAINT "support_work_orders_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_work_orders" DROP CONSTRAINT IF EXISTS "support_work_orders_claimed_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "support_work_orders" ADD CONSTRAINT "support_work_orders_claimed_by_users_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_work_orders_message_uq" ON "support_work_orders" USING btree ("room_id","message_id","project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_work_orders_open_idx" ON "support_work_orders" USING btree ("project_id","created_at") WHERE status IN ('filed', 'claimed');--> statement-breakpoint
INSERT INTO "outbox_event_types" ("type") VALUES ('workOrder.filed') ON CONFLICT DO NOTHING;
