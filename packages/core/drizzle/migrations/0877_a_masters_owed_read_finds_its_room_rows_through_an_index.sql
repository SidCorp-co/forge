-- ISS-2304 r9: a master's owed read finds the room rows it owes by the tool that wrote them (an owner
-- wait surfaced, a promise, an ask, a post naming a row) or by a member line's age
-- (`support/master-voice-owed.ts:roomMessagesOwed`). Nothing indexed `support_actions` by either, so
-- each read scanned the whole table, every room of every project, on every owed read of every master:
-- on a 300k-row table the four took 223, 75, 71 and 60 ms of one read, against 0.1 to 39 ms with these.
--
-- ROLLBACK: DROP INDEX IF EXISTS "support_actions_tool_created_idx"; DROP INDEX IF EXISTS "support_actions_message_in_actor_idx";
-- The `when` is the `Next free:` of `node scripts/check-migration-order.mjs` at the time of writing; re-derive it at rebase.
CREATE INDEX IF NOT EXISTS "support_actions_tool_created_idx" ON "support_actions" USING btree ("tool","created_at") WHERE "tool" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_actions_message_in_actor_idx" ON "support_actions" USING btree ("actor_kind","created_at") WHERE "kind" = 'message_in';
