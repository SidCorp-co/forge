-- ISS-1847 (REQ-126, owner ruling 2026-12-16 13:22Z): a k8s machine declares how its agent reaches the
-- cluster, `in_cluster` (own ServiceAccount) or `direct_key` (an out-of-cluster agent with a kubeconfig),
-- as data on the machine. Every k8s machine declared so far is a direct-key one: the in-cluster kind
-- was not built, so the backfill names that and no row is left to be guessed.
-- ROLLBACK: ALTER TABLE "servers" DROP CONSTRAINT "servers_k8s_mode_chk"; ALTER TABLE "servers" DROP COLUMN "k8s_mode".
ALTER TABLE "servers" ADD COLUMN IF NOT EXISTS "k8s_mode" text;
--> statement-breakpoint
UPDATE "servers" SET "k8s_mode" = 'direct_key' WHERE "kind" = 'k8s' AND "k8s_mode" IS NULL;
--> statement-breakpoint
ALTER TABLE "servers" DROP CONSTRAINT IF EXISTS "servers_k8s_mode_chk";
--> statement-breakpoint
ALTER TABLE "servers" ADD CONSTRAINT "servers_k8s_mode_chk" CHECK (("servers"."kind" = 'k8s' AND "servers"."k8s_mode" IN ('in_cluster', 'direct_key')) OR ("servers"."kind" <> 'k8s' AND "servers"."k8s_mode" IS NULL));
