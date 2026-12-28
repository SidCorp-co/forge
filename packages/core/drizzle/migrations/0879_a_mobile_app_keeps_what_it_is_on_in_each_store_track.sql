-- ISS-2341 (REQ-159, FB-1700): what each mobile app of a project is on in each store track (Google Play
-- internal, closed, open, production; App Store testflight, release), one row per app, store and track,
-- with its version, build id, rollout and since-date. Nothing here points at a release: a store track is
-- kept apart from the project's server release sequence. A new table, so nothing existing is touched.
--
-- ROLLBACK: DROP TABLE IF EXISTS "store_tracks";
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "store_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
	"app" text NOT NULL,
	"store" text NOT NULL,
	"track" text NOT NULL,
	"version" text NOT NULL,
	"build" text,
	"rollout" real,
	"since" timestamp with time zone NOT NULL,
	"note" text,
	"written_via" text NOT NULL,
	"written_by" uuid REFERENCES "users"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_tracks_track_chk" CHECK (("store", "track") IN (('play', 'internal'), ('play', 'closed'), ('play', 'open'), ('play', 'production'), ('app_store', 'testflight'), ('app_store', 'release'))),
	CONSTRAINT "store_tracks_rollout_chk" CHECK ("rollout" IS NULL OR ("rollout" >= 0 AND "rollout" <= 100)),
	CONSTRAINT "store_tracks_written_via_chk" CHECK ("written_via" IN ('rest', 'room'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "store_tracks_app_track_uq" ON "store_tracks" ("project_id", lower("app"), "store", "track");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_tracks_project_id_idx" ON "store_tracks" ("project_id");
