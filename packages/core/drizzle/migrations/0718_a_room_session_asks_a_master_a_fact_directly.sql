-- ISS-1678 (REQ-121 BC-3): a room session asks a project's master a fact directly. outbox_event_types
-- takes `roomAsk.asked`, the event the question is written under in the room's own transaction and the
-- master-wake consumer reads.
--
-- ROLLBACK: DELETE FROM outbox_event_types WHERE type = 'roomAsk.asked'; (once no outbox row holds it)

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
INSERT INTO "outbox_event_types" ("type") VALUES ('roomAsk.asked') ON CONFLICT DO NOTHING;
