// What Forge already holds for a project, and the check an agent calls before it says a resource is
// missing or asks a person for one (ISS-1693; owner via orchestrator 2026-12-08: the sid-growth master said
// it had no browser and no live test account, and its room agent relayed both to the owner as asks, while
// a Forge Box and two test-scope secrets stood held). A check, never a refusal: an agent that works the
// wrong way is answered with a tool it can call and the text it reads (`VISION: kernel-hard-policy-soft`).

import { z } from "zod";
import type { ProjectHolder } from "./project-holders.js";
import { supportThreadIdSchema } from "./support.js";

/** The kinds of resource an agent says it lacks or asks a person for. */
export const CAPABILITY_KINDS = [
	"account",
	"browser",
	"key",
	"environment",
	"repository",
	"other",
] as const;
export type CapabilityKind = (typeof CAPABILITY_KINDS)[number];

/** Which agent reads the answer: a master's doors are REST and the CLI, a room agent's are support acts. */
export const CAPABILITY_AUDIENCES = ["master", "room"] as const;
export type CapabilityAudience = (typeof CAPABILITY_AUDIENCES)[number];

export const CAPABILITY_WANT_MAX = 300;

/** The check's request: the resource in the agent's own words, and the kind where it knows it. */
export const capabilityCheckRequestSchema = z.strictObject({
	want: z
		.string()
		.trim()
		.min(1)
		.max(CAPABILITY_WANT_MAX)
		.describe(
			"the resource you are about to say is missing or ask a person for, in your own words: a browser, a login to test with, a key, an environment, a repository binding",
		),
	kind: z
		.enum(CAPABILITY_KINDS)
		.optional()
		.describe(
			"account, browser, key, environment or repository (a source binding) where you know which; omitted, Forge reads it from the words and says what it read",
		),
});
export type CapabilityCheckRequest = z.infer<
	typeof capabilityCheckRequestSchema
>;

export const CAPABILITY_CHECK_SHAPE = "{ want, kind? }";

/** One thing Forge holds for the project, and the door that serves it. */
export interface CapabilityHeld {
	kind: Exclude<CapabilityKind, "other">;
	/** Its name as Forge holds it: an actor, a secret, an environment, a box mode. */
	name: string;
	/** What it is, in a line. */
	what: string;
	/** The door that serves it, for the agent that asked. */
	door: string;
}

/**
 * A grant the want needs and the project does not hold (ISS-1987): what is missing, the door that
 * grants it, and the sentence a judging run records as the `why` of a skipped verdict so its skip names
 * the grant rather than going silent.
 */
export interface CapabilityMissingGrant {
	grant: string;
	door: string;
	skipReason: string;
}

export interface CapabilityCheckAnswer {
	projectId: string;
	asked: string;
	/** The kinds the words were read as; `read` says whether the caller named them or Forge did. */
	kinds: CapabilityKind[];
	read: "named" | "from-words";
	/** What Forge holds of those kinds, or of every kind where the words named none. */
	held: CapabilityHeld[];
	/** A kind that was asked for and that Forge holds none of: the one case where there is nothing to use. */
	heldNone: CapabilityKind[];
	/** Whether this ask was counted as an ask for a resource Forge already held. */
	counted: boolean;
	/** Grants the want names that no held item answers: each with its door and a ready skip reason. */
	missingGrants?: CapabilityMissingGrant[];
	/** Who the project records as holding the account or taking the human step asked for, and how to ask them (ISS-2396 c8). */
	holders?: ProjectHolder[];
	say: string;
}

/** One day's count of asks for a resource Forge already held, by kind. */
export interface CapabilityHeldAskDay {
	day: string;
	total: number;
	byKind: Partial<Record<CapabilityKind, number>>;
}

/** `holds`: the check as a room agent calls it, from the thread it is about to answer in; Forge reads the kind from its words. */
export const supportHoldsRequestSchema = capabilityCheckRequestSchema
	.omit({ kind: true })
	.extend({
		thread: supportThreadIdSchema.describe(
			"the thread you are about to say the resource is missing in, or ask for it in, as you were handed it",
		),
	});
export type SupportHoldsRequest = z.infer<typeof supportHoldsRequestSchema>;

export const SUPPORT_HOLDS_SHAPE = "{ thread, want }";
