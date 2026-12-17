-- ISS-1885 (REQ-128 BC-5): the work order is gone with the relay it served (ISS-1785): a master voices its
-- own rooms and takes work from the thread itself. `support_work_orders` is dropped and the
-- `workOrder.filed` event type unseeded. The migration refuses to drop a ledger that still holds an
-- order nobody settled: such a row is a member's request no later turn would answer, so the deploy
-- aborts naming it. Outbox rows of the type are removed first; their only reader was the master wake,
-- which the ledger's drop makes moot.
--
-- ROLLBACK: restore 0723's table and event type. The dropped orders are not recoverable: roll back only
-- before the drop is applied.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
DO $$
DECLARE open_order record;
BEGIN
  IF to_regclass('public.support_work_orders') IS NOT NULL THEN
    SELECT id, room_id, thread, status INTO open_order
      FROM support_work_orders WHERE status IN ('filed', 'claimed') ORDER BY created_at LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'support_work_orders row % (room %, thread %, status %) is an order nobody settled and no table holds it any more: settle it as done, failed or declined, then deploy again',
        open_order.id, open_order.room_id, open_order.thread, open_order.status;
    END IF;
  END IF;
END $$;--> statement-breakpoint
DROP TABLE IF EXISTS "support_work_orders";--> statement-breakpoint
DELETE FROM "pipeline_outbox" WHERE "type" = 'workOrder.filed';--> statement-breakpoint
DELETE FROM "outbox_event_types" WHERE "type" = 'workOrder.filed';
