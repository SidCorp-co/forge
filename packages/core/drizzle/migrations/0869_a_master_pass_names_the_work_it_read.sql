-- ISS-2283 (FB-1507 c1, ISS-2223 c2): a pass names the digest of the owed work it read, so a project whose
-- owed work gained nothing since its last finished pass is placed no master, and a run of passes that left
-- what they read as they found it lengthens the interval before the next wake.
--
-- ROLLBACK: ALTER TABLE master_passes DROP COLUMN read_digest;
ALTER TABLE "master_passes" ADD COLUMN "read_digest" text;
