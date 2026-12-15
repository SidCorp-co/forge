-- ISS-1834: a channel record holds what the room's decider decided and what is waiting, each dated,
-- sourced and carrying the condition to recheck it, beside its rules.
--   support_channel_rules.kind     rule (default, every existing row), decision or wait
--   support_channel_rules.recheck  when the entry is to be read again; required for a decision or a wait
-- A rule stays one per message (its upsert); a decision or a wait never collides with it, so the unique
-- index narrows to kind = 'rule'.
-- ROLLBACK: DROP INDEX support_channel_rules_message_uq; recreate it without the kind term;
--   ALTER TABLE support_channel_rules DROP COLUMN recheck, DROP COLUMN kind (decisions and waits are lost).
ALTER TABLE "support_channel_rules" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'rule' NOT NULL;--> statement-breakpoint
ALTER TABLE "support_channel_rules" ADD COLUMN IF NOT EXISTS "recheck" text;--> statement-breakpoint
ALTER TABLE "support_channel_rules" DROP CONSTRAINT IF EXISTS "support_channel_rules_kind_chk";--> statement-breakpoint
ALTER TABLE "support_channel_rules" ADD CONSTRAINT "support_channel_rules_kind_chk" CHECK ("support_channel_rules"."kind" IN ('rule', 'decision', 'wait') AND ("support_channel_rules"."kind" = 'rule' OR ("support_channel_rules"."recheck" IS NOT NULL AND "support_channel_rules"."message_id" IS NOT NULL)));--> statement-breakpoint
DROP INDEX IF EXISTS "support_channel_rules_message_uq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_channel_rules_message_uq" ON "support_channel_rules" USING btree ("channel_id","message_id") WHERE "support_channel_rules"."removed_at" IS NULL AND "support_channel_rules"."message_id" IS NOT NULL AND "support_channel_rules"."kind" = 'rule';
