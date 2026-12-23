import { z } from "zod";
import { REASON_LINE_MAX } from "./reason-text.js";
import type { RefusalStatuses } from "./refusal.js";
import { TIER_POLICY_REFUSAL_CODES } from "./tiers.js";

export const TEACHING_REFUSAL_CODES = [
	"TEACHING_REFUSED",
	"TEACHING_TEXT_MISSING",
	"TEACHING_REQUIRED_MISSING",
	"TEACHING_TEXT_OVER_BUDGET",
	"TEACHING_DOOR_UNKNOWN",
	"TEACHING_LOCKED",
	"TEACHING_SNAPSHOT_UNKNOWN",
	"TEACHING_CANDIDATE_STALE",
	"TEACHING_NO_PREVIOUS",
	...TIER_POLICY_REFUSAL_CODES,
] as const;

export type TeachingRefusalCode = (typeof TEACHING_REFUSAL_CODES)[number];

export const TEACHING_REFUSAL_STATUSES = {
	TEACHING_TEXT_MISSING: 404,
	TEACHING_SNAPSHOT_UNKNOWN: 404,
	TEACHING_LOCKED: 409,
	TEACHING_CANDIDATE_STALE: 409,
	TEACHING_NO_PREVIOUS: 409,
} as const satisfies RefusalStatuses<TeachingRefusalCode>;

export const TEACHING_SCOPES = ["platform", "org", "project"] as const;
export type TeachingScope = (typeof TEACHING_SCOPES)[number];

export const TEACHING_STATES = [
	"candidate",
	"active",
	"superseded",
	"rolled_back",
] as const;
export type TeachingState = (typeof TEACHING_STATES)[number];

export const TEACHING_SLUG = /^[a-z0-9][a-z0-9-]*$/;
export const TEACHING_SLUG_MAX = 120;
export const TEACHING_TEXT_MAX_BYTES = 16_384;

export const teachingWriteSchema = z.strictObject({
	title: z.string().trim().min(1).max(300),
	summary: z.string().trim().min(1).max(700).optional(),
	body: z
		.string()
		.refine((s) => s.trim().length > 0, "body must contain more than whitespace"),
	doors: z.array(z.string().trim().min(1).max(300)).max(40).default([]),
	locked: z.boolean().default(false),
	reason: z.string().trim().min(1).max(REASON_LINE_MAX),
});
export type TeachingWrite = z.infer<typeof teachingWriteSchema>;
export const TEACHING_WRITE_SHAPE = `{ title: string (1-300), summary?: string (1-700, a guide's line in the guide index; the one held stands when left out), body: string (at most ${TEACHING_TEXT_MAX_BYTES} bytes), doors?: string[] (each a door Forge serves), locked?: boolean (a lower tier's entry the higher tiers may not override), reason: string (1-500, what the conversation or review learned) }`;

export const teachingReasonSchema = z.strictObject({
	reason: z.string().trim().min(1).max(REASON_LINE_MAX),
});
export const TEACHING_REASON_SHAPE = "{ reason: string (1-500) }";

export interface TeachingEntry {
	slug: string;
	title: string;
	/** A guide's line in the guide index; a page of a guide and a text that is no guide carry none. */
	summary?: string;
	body: string;
	version: number;
	doors: string[];
	locked: boolean;
}

export interface TeachingText extends TeachingEntry {
	from: TeachingScope;
	snapshotId: string;
}

export interface TeachingSnapshotView {
	id: string;
	scope: TeachingScope;
	orgId: string | null;
	projectId: string | null;
	state: TeachingState;
	previousId: string | null;
	baseId: string | null;
	slugs: { slug: string; version: number; bytes: number }[];
	reason: string;
	createdBy: string | null;
	createdByName: string | null;
	createdAt: string;
	activatedAt: string | null;
	activatedBy: string | null;
	activatedByName: string | null;
	endedBy: string | null;
	endedByName: string | null;
	endedReason: string | null;
}

export interface TeachingInForce {
	slug: string;
	title: string;
	version: number;
	from: TeachingScope;
	bytes: number;
	locked: boolean;
}

export interface TeachingList {
	effective: TeachingInForce[];
	snapshots: TeachingSnapshotView[];
}

/** One snapshot with the texts it holds, whatever its state: what a rollback would return to is read here. */
export interface TeachingSnapshotRead extends TeachingSnapshotView {
	entries: TeachingEntry[];
}
