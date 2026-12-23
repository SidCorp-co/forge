-- ISS-2088: Forge raises a release's approval request itself where landed work waited past two hours
-- and nobody asked. The row keeps the project owner it acted for, so it says which asks were Forge's.
ALTER TABLE "release_approvals" ADD COLUMN "asked_as" text DEFAULT 'person' NOT NULL;--> statement-breakpoint
ALTER TABLE "release_approvals" ADD CONSTRAINT "release_approvals_asked_as_chk" CHECK ("asked_as" IN ('person', 'automatic'));
