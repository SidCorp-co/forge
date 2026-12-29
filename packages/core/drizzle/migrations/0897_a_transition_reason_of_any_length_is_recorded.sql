-- ISS-2348: `kernel_transitions_reason_idx` (0111) was a btree over the free-text reason, and Postgres
-- refuses a btree entry past about 2.7 KB, so every transition whose reason was longer failed its
-- insert (a release record closing issues with the whole account as the reason). Nothing reads by
-- reason through it: each query naming `reason` is scoped by `entity_id` first, which
-- `kernel_transitions_entity_idx` serves, and a `LIKE '%…%'` match takes no btree anyway.
--
-- ROLLBACK: CREATE INDEX IF NOT EXISTS "kernel_transitions_reason_idx" ON "kernel_transitions" ("reason");
-- (it refuses to build while any reason is over the limit).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
DROP INDEX IF EXISTS "kernel_transitions_reason_idx";
