// A room agent's write of a store track (ISS-2341): the same write a master sends to
// PUT /api/projects/:id/store-tracks, with the thread it was said in. Its app, store and track are read
// as sent and judged by the store track door itself, so a wrong one is refused by its own name
// (STORE_TRACK_APP_MISSING, _STORE_UNKNOWN, _TRACK_UNKNOWN) with the valid shape, never a bare type fault.

import { z } from "zod";
import {
	STORE_TRACK_APP_MAX,
	STORE_TRACK_NOTE_MAX,
	STORE_TRACK_SHAPE,
} from "./store-tracks.js";
import { supportThreadIdSchema } from "./support.js";

export const supportStoreTrackRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
	app: z
		.string()
		.max(STORE_TRACK_APP_MAX)
		.optional()
		.describe("the app's name as people say it, e.g. Orvio or Orvio POS"),
	store: z.string().max(40).optional().describe("play | app_store"),
	track: z
		.string()
		.max(40)
		.optional()
		.describe(
			"play: internal | closed | open | production; app_store: testflight | release",
		),
	version: z
		.string()
		.max(64)
		.optional()
		.describe("the version name, e.g. 1.0.2"),
	since: z
		.string()
		.max(40)
		.optional()
		.describe("when this build has stood on this track, an ISO date or time"),
	build: z
		.string()
		.max(64)
		.optional()
		.describe("Play's versionCode or the App Store's build number"),
	rollout: z
		.number()
		.optional()
		.describe("the percentage of users a staged rollout reaches, 0-100"),
	note: z
		.string()
		.max(STORE_TRACK_NOTE_MAX)
		.optional()
		.describe(
			"how it got there, e.g. promoted in the Play Console by the owner",
		),
});
export type SupportStoreTrackRequest = z.infer<
	typeof supportStoreTrackRequestSchema
>;

export const SUPPORT_STORE_TRACK_SHAPE = `{ thread, ...${STORE_TRACK_SHAPE} }`;
