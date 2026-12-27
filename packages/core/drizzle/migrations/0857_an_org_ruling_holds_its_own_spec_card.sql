-- ISS-2286 (ISS-1563 c5): a spec card on an organization's ruling had no place but a project entry under
-- the ruling's slug, which takes the ruling's place in that project. The ruling now keeps its own card and
-- the log of its changes in `metadata`, as a project rule does.
--
-- ROLLBACK: ALTER TABLE "org_knowledge_entries" DROP COLUMN "metadata"; drops the cards written since.
-- The `when` is above every sibling builder's (0856); re-derive it at rebase.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "org_knowledge_entries" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;
