-- A draft's name carries to its cut only over the roster it was named over (ISS-2276 c72, sid-growth
-- 0.176.9): the draft naming keeps that roster. A row written before it reads NULL, the old rule.
ALTER TABLE "release_draft_namings" ADD COLUMN IF NOT EXISTS "roster" jsonb;
