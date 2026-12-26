-- ISS-2289 c25 (ISS-2253, FB-1382): a draft its sender will never submit could not be removed; the end guard
-- took only a published document. A withdraw now also ends a draft, a supersede still ends only a published
-- document, and a withdrawn draft is held final: no update reaches it after.
--
-- ROLLBACK: restore channel_document_end_guard from 0328 and drop channel_documents_withdrawn_trg with its function.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION channel_document_end_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_state text;
BEGIN
  SELECT state INTO current_state FROM channel_documents WHERE id = NEW.document_id;
  IF NEW.verb = 'withdraw' AND current_state = 'draft' THEN
    RETURN NEW;
  END IF;
  IF current_state IS DISTINCT FROM 'published' THEN
    RAISE EXCEPTION 'channel_document_events: % ends only a published document (a withdraw also an unsubmitted draft), and % is %', NEW.verb, NEW.document_id, coalesce(current_state, 'absent');
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION channel_document_withdrawn_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM channel_document_events e WHERE e.document_id = OLD.id AND e.verb = 'withdraw') THEN
    RAISE EXCEPTION 'channel_documents: % is withdrawn, and a withdrawn document is never changed', coalesce(OLD.number, OLD.id::text);
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER channel_documents_withdrawn_trg BEFORE UPDATE ON "channel_documents" FOR EACH ROW EXECUTE FUNCTION channel_document_withdrawn_guard();
