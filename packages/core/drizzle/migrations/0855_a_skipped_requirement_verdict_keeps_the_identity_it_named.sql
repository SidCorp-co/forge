-- A skipped verdict on a business criterion keeps the commit or release it named (ISS-2276, FB-1500):
-- the judged check allowed a skip neither, so the door answered 201 and stored it with no identity.
-- A skip still names at most one, and may name none; coverage reads no skip as a judgement.
--
-- No row is rewritten: every existing skip names neither. ROLLBACK: null the two columns on skipped
-- rows, then restore the check 0583 wrote.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "requirement_criterion_verdicts" DROP CONSTRAINT IF EXISTS "requirement_criterion_verdicts_judged_chk";--> statement-breakpoint
ALTER TABLE "requirement_criterion_verdicts" ADD CONSTRAINT "requirement_criterion_verdicts_judged_chk" CHECK (("verdict" = 'skipped' AND ("commit_sha" IS NULL OR "release_version" IS NULL)) OR ("verdict" <> 'skipped' AND ("commit_sha" IS NULL) <> ("release_version" IS NULL) AND cardinality("evidence") > 0));
