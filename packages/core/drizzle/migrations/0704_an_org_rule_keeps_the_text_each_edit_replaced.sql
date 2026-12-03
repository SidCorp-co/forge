-- ISS-1539 (REQ-117 BC-1) — the rules ledger keeps an audit log of changes for every rule. A project
-- rule has kept the text each rewrite replaced since 0630 (`knowledge_entry_revisions`); an org
-- ruling kept none, so the ledger read an empty log beside a ruling edited many times.
--
-- An org entry now keeps the text each edit replaced (`org_knowledge_entry_revisions`), recorded by a
-- trigger on the title or body changing, with who wrote the new text. NO BACKFILL: the edits made
-- before this migration were never kept and are not invented; the ledger read says so where it
-- serves the log.
--
-- ROLLBACK: DROP TRIGGER IF EXISTS org_knowledge_entries_record_replacement ON org_knowledge_entries;
--           DROP FUNCTION IF EXISTS forge_record_org_knowledge_replacement();
--           DROP TABLE IF EXISTS org_knowledge_entry_revisions;

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "org_knowledge_entry_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"replaced_by" uuid,
	"replaced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_knowledge_entry_revisions_entry_fk" FOREIGN KEY ("entry_id") REFERENCES "org_knowledge_entries"("id") ON DELETE cascade,
	CONSTRAINT "org_knowledge_entry_revisions_org_fk" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE cascade,
	CONSTRAINT "org_knowledge_entry_revisions_by_fk" FOREIGN KEY ("replaced_by") REFERENCES "users"("id") ON DELETE set null
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_knowledge_entry_revisions_entry_replaced_idx" ON "org_knowledge_entry_revisions" USING btree ("entry_id", "replaced_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION forge_record_org_knowledge_replacement() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO org_knowledge_entry_revisions (entry_id, org_id, slug, title, body, replaced_by, replaced_at)
  VALUES (OLD.id, OLD.org_id, OLD.slug, OLD.title, OLD.body, NEW.updated_by, NEW.updated_at);
  RETURN NULL;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS org_knowledge_entries_record_replacement ON org_knowledge_entries;--> statement-breakpoint
CREATE TRIGGER org_knowledge_entries_record_replacement
  AFTER UPDATE ON org_knowledge_entries
  FOR EACH ROW
  WHEN (OLD.body IS DISTINCT FROM NEW.body OR OLD.title IS DISTINCT FROM NEW.title)
  EXECUTE FUNCTION forge_record_org_knowledge_replacement();
