-- ISS-1606 (REQ-120 BC-1): a master's say in a case reaches the room agent that asked it, in the thread
-- it asked from. outbox_event_types takes `case.masterSaid`, the event the say is written under in the
-- case's own transaction and the support-case-answer consumer reads.
--
-- ROLLBACK: DELETE FROM outbox_event_types WHERE type = 'case.masterSaid'; (once no outbox row holds it)

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
INSERT INTO "outbox_event_types" ("type") VALUES ('case.masterSaid') ON CONFLICT DO NOTHING;
