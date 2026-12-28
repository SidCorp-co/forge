// What each of a project's mobile apps is on in each store track (REQ-159, ISS-2341): Google Play's
// internal, closed, open and production tracks and the App Store's TestFlight and release, each with
// the version, build id, rollout and the date it has stood since. Kept apart from the project's server
// release sequence: writing a store track creates, moves or renumbers no release. A store release made
// outside Forge is recorded here as well (Orvio 1.0.2, promoted to production on 2026-12-14 in the Play
// Console, was read as unreleased on 2026-12-28 because no record held it: FB-1700).

import { z } from "zod";

export const STORES = ["play", "app_store"] as const;
export type Store = (typeof STORES)[number];

/** Each store's tracks, in the order a build moves through them. */
export const STORE_TRACKS = {
	play: ["internal", "closed", "open", "production"],
	app_store: ["testflight", "release"],
} as const satisfies Record<Store, readonly string[]>;
export type StoreTrack = (typeof STORE_TRACKS)[Store][number];

/** The track the public installs from: a build there is released to everyone its rollout reaches. */
export const PUBLIC_TRACK = {
	play: "production",
	app_store: "release",
} as const satisfies Record<Store, StoreTrack>;

export const STORE_TRACK_APP_MAX = 120;
export const STORE_TRACK_NOTE_MAX = 500;

/** The valid shape, said whole in every refusal of a store track write. */
export const STORE_TRACK_SHAPE = `{ app, store, track, version, since, build?, rollout?, note? }: \`app\` the app's name as people say it; \`store\` ${STORES.join(" | ")}; \`track\` for play ${STORE_TRACKS.play.join(" | ")}, for app_store ${STORE_TRACKS.app_store.join(" | ")}; \`since\` an ISO date or time; \`rollout\` a percentage 0-100`;

export const STORE_TRACK_REFUSAL_CODES = [
	/** A store track write naming no app (ISS-2341). */
	"STORE_TRACK_APP_MISSING",
	/** A store track write naming a store that is neither play nor app_store (ISS-2341). */
	"STORE_TRACK_STORE_UNKNOWN",
	/** A store track write naming a track its store does not have (ISS-2341). */
	"STORE_TRACK_TRACK_UNKNOWN",
] as const;
export type StoreTrackRefusalCode = (typeof STORE_TRACK_REFUSAL_CODES)[number];

/** Input faults, answered 400 like every other field a body gets wrong. */
export const STORE_TRACK_REFUSAL_STATUSES = {
	STORE_TRACK_APP_MISSING: 400,
	STORE_TRACK_STORE_UNKNOWN: 400,
	STORE_TRACK_TRACK_UNKNOWN: 400,
} as const satisfies Record<StoreTrackRefusalCode, 400>;

const ALL_TRACKS = [
	...new Set([...STORE_TRACKS.play, ...STORE_TRACKS.app_store]),
] as [StoreTrack, ...StoreTrack[]];

/** The fields of one store track write, before its track is judged against its store. */
export const storeTrackFieldsSchema = z.object({
	app: z
		.string()
		.trim()
		.min(1)
		.max(STORE_TRACK_APP_MAX)
		.describe("the app's name as people say it, e.g. Orvio or Orvio POS"),
	store: z.enum(STORES),
	track: z.enum(ALL_TRACKS).describe("a track of the store named"),
	version: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.describe("the version name, e.g. 1.0.2"),
	since: z
		.union([z.iso.datetime({ offset: true }), z.iso.date()])
		.describe("when this build has stood on this track"),
	build: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.optional()
		.describe("the build id: Play's versionCode, the App Store's build number"),
	rollout: z
		.number()
		.min(0)
		.max(100)
		.optional()
		.describe("the percentage of users a staged rollout reaches"),
	note: z
		.string()
		.trim()
		.min(1)
		.max(STORE_TRACK_NOTE_MAX)
		.optional()
		.describe(
			"how it got there, e.g. promoted in the Play Console by the owner",
		),
});

/** A track must be one of its own store's. */
export function trackOfStore(
	value: { store?: unknown; track?: unknown },
	ctx: z.RefinementCtx,
): void {
	const tracks = STORE_TRACKS[value.store as Store] as
		| readonly string[]
		| undefined;
	if (tracks && !tracks.includes(value.track as string)) {
		ctx.addIssue({
			code: "custom",
			path: ["track"],
			message: `${String(value.track)} is not a track of ${String(value.store)}, whose tracks are ${tracks.join(", ")}`,
		});
	}
}

export const storeTrackWriteSchema = storeTrackFieldsSchema
	.strict()
	.superRefine(trackOfStore);
export type StoreTrackWrite = z.infer<typeof storeTrackFieldsSchema>;

/** One app's state on one store track, as every reader is served it. */
export interface StoreTrackState {
	app: string;
	store: Store;
	track: StoreTrack;
	version: string;
	build: string | null;
	rollout: number | null;
	since: string;
	note: string | null;
	/** Whether this is the store's public track: a build here is released to the users its rollout reaches. */
	public: boolean;
	writtenVia: "rest" | "room";
	updatedAt: string;
}

/** A write's answer: the state now held, and the one it replaced. */
export interface StoreTrackWriteAnswer {
	state: StoreTrackState;
	replaced: StoreTrackState | null;
	/** Said once so no reader takes it for a release: no server release was created, moved or renumbered. */
	releases: "untouched";
}

export interface StoreTracksView {
	tracks: StoreTrackState[];
}
