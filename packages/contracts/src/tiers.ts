// The tier of a resource an agent acts on (ISS-2034, ISS-2035, REQ-141). Core knows which tier a
// resource is and refuses an act the tier does not reach, by name; what each tier allows is the
// project's own policy, inside the boundary core holds (VISION: kernel-hard-policy-soft): the
// `tier-policy` text of its teaching snapshots (REQ-140 BC-1).

import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";

/** Broadest first: a sandbox is isolated, production is what people depend on. */
export const RESOURCE_TIERS = [
	"sandbox",
	"development",
	"staging",
	"production",
] as const;
export type ResourceTier = (typeof RESOURCE_TIERS)[number];

/** What an undeclared resource reads as, a box apart (`UNDECLARED_BOX_TIER`). */
export const STRICTEST_TIER: ResourceTier = "production";

export const UNDECLARED_BOX_TIER: ResourceTier = "development";

export const TIER_RESOURCE_KINDS = [
	"environment",
	"server",
	"preview",
	"secret",
	"box",
] as const;
export type TierResourceKind = (typeof TIER_RESOURCE_KINDS)[number];

/** `read` looks, `write` operates a machine, `configure` changes what an environment is set to. */
export const TIER_ACTS = ["read", "write", "configure"] as const;
export type TierAct = (typeof TIER_ACTS)[number];

/** Least to most: `refuse` stops the act, `approval` waits for a person, `allow` lets the agent act. */
export const TIER_REACHES = ["refuse", "approval", "allow"] as const;
export type TierReach = (typeof TIER_REACHES)[number];

export type TierAllows = Record<ResourceTier, Record<TierAct, TierReach>>;

/** The starting policy: what a project reads for each act no active `tier-policy` text names. */
export const ORG_TIER_ALLOWS: TierAllows = {
	sandbox: { read: "allow", write: "allow", configure: "allow" },
	development: { read: "allow", write: "allow", configure: "allow" },
	staging: { read: "allow", write: "allow", configure: "approval" },
	production: { read: "allow", write: "approval", configure: "approval" },
};

/** The most a project may allow: no setting reaches past it, whatever the project writes. */
export const TIER_BOUNDARY: TierAllows = {
	sandbox: { read: "allow", write: "allow", configure: "allow" },
	development: { read: "allow", write: "allow", configure: "allow" },
	staging: { read: "allow", write: "allow", configure: "allow" },
	production: { read: "allow", write: "approval", configure: "approval" },
};

const rank = (reach: TierReach) => TIER_REACHES.indexOf(reach);

/** The tier a project document environment's own `tier` field is read as. */
export const DOCUMENT_TIER: Record<string, ResourceTier> = {
	preview: "sandbox",
	dev: "development",
	staging: "staging",
	production: "production",
};

/** The tier a server's `environment` is read as. */
export const SERVER_ENVIRONMENT_TIER: Record<string, ResourceTier> = {
	dev: "development",
	stg: "staging",
	prod: "production",
};

/** `kind:name` as a project declares a resource's tier: `server:db-1`, `environment:dev`. */
export const TIER_RESOURCE_KEY = new RegExp(
	`^(${TIER_RESOURCE_KINDS.join("|")}):[a-z0-9][a-z0-9-]{0,62}$`,
);

const reachSchema = z.enum(TIER_REACHES);
const actsSchema = z.strictObject({
	read: reachSchema.optional(),
	write: reachSchema.optional(),
	configure: reachSchema.optional(),
});

export const tierAllowsSchema = z.strictObject({
	sandbox: actsSchema.optional(),
	development: actsSchema.optional(),
	staging: actsSchema.optional(),
	production: actsSchema.optional(),
});

export const policyTiersSchema = z.strictObject({
	/** Which of the project's resources is which tier; the rest read their own environment's, or the strictest. */
	declared: z
		.record(z.string().regex(TIER_RESOURCE_KEY), z.enum(RESOURCE_TIERS))
		.optional(),
	/** What each tier allows an agent, over the org's starting policy; only the acts named. */
	allows: tierAllowsSchema.optional(),
});
export type PolicyTiers = z.infer<typeof policyTiersSchema>;

/** The org's allowances with a project's own laid over them. */
export function effectiveTierAllows(
	own: PolicyTiers["allows"] | undefined,
): TierAllows {
	const out = {} as TierAllows;
	for (const tier of RESOURCE_TIERS) {
		out[tier] = { ...ORG_TIER_ALLOWS[tier], ...(own?.[tier] ?? {}) } as Record<
			TierAct,
			TierReach
		>;
	}
	return out;
}

export interface TierProblem {
	code: TierPolicyRefusalCode;
	path: string;
	detail: string;
}

/** What is wrong with a policy's `allows`, each fault named at its path; empty when it holds. */
export function tierAllowsProblems(
	own: PolicyTiers["allows"] | undefined,
): TierProblem[] {
	const out: TierProblem[] = [];
	const effective = effectiveTierAllows(own);
	for (const tier of RESOURCE_TIERS) {
		for (const act of TIER_ACTS) {
			const set = own?.[tier]?.[act];
			if (set === undefined) continue;
			if (rank(set) > rank(TIER_BOUNDARY[tier][act])) {
				out.push({
					code: "TIER_ALLOW_EXCEEDS_BOUNDARY",
					path: `/body/allows/${tier}/${act}`,
					detail: `${tier} cannot allow ${act} as \`${set}\`: core's boundary for that tier is \`${TIER_BOUNDARY[tier][act]}\`; set it to \`${TIER_BOUNDARY[tier][act]}\` or below`,
				});
			}
		}
	}
	for (const act of TIER_ACTS) {
		for (let i = 1; i < RESOURCE_TIERS.length; i++) {
			const broader = RESOURCE_TIERS[i - 1] as ResourceTier;
			const tighter = RESOURCE_TIERS[i] as ResourceTier;
			if (rank(effective[tighter][act]) > rank(effective[broader][act])) {
				out.push({
					code: "TIER_ALLOW_CONTRADICTS",
					path: `/body/allows/${tighter}/${act}`,
					detail: `${tighter} allows ${act} as \`${effective[tighter][act]}\` while ${broader}, the broader tier, allows it as \`${effective[broader][act]}\`; a tighter tier never allows more than a broader one`,
				});
			}
		}
	}
	return out;
}

export const TIER_POLICY_SLUG = "tier-policy";

export const TIER_POLICY_SHAPE = `a JSON object { declared?: { "<kind>:<name>": ${RESOURCE_TIERS.map((t) => `"${t}"`).join(" | ")} }, allows?: { <tier>: { ${TIER_ACTS.join("?, ")}?: ${TIER_REACHES.map((t) => `"${t}"`).join(" | ")} } } }, kind one of ${TIER_RESOURCE_KINDS.join(", ")}; {} is the starting policy`;

export type TierPolicyRead =
	| { ok: true; policy: PolicyTiers }
	| { ok: false; problems: TierProblem[] };

export function readTierPolicy(body: string): TierPolicyRead {
	const malformed = (path: string, detail: string): TierProblem => ({
		code: "TIER_POLICY_MALFORMED",
		path,
		detail: `${detail}; a tier policy is ${TIER_POLICY_SHAPE}`,
	});
	let raw: unknown;
	try {
		raw = JSON.parse(body);
	} catch (err) {
		return {
			ok: false,
			problems: [malformed("/body", `the body is not JSON (${(err as Error).message})`)],
		};
	}
	const parsed = policyTiersSchema.safeParse(raw);
	if (!parsed.success) {
		return {
			ok: false,
			problems: parsed.error.issues.flatMap((issue) => {
				const at = `/body${issue.path.map((k) => `/${String(k)}`).join("")}`;
				return issue.code === "unrecognized_keys"
					? issue.keys.map((k) => malformed(`${at}/${k}`, `\`${k}\` is no key here`))
					: [malformed(at, issue.message)];
			}),
		};
	}
	const problems = tierAllowsProblems(parsed.data.allows);
	return problems.length > 0
		? { ok: false, problems }
		: { ok: true, policy: parsed.data };
}

/** The sentence a refusal for an act past its tier carries: resource, tier, what it needed, who may grant. */
export function tierActRefusalDetail(input: {
	kind: TierResourceKind;
	name: string;
	tier: ResourceTier;
	act: TierAct;
	reach: TierReach;
	grantors: string;
	via: string;
	/** What the agent does instead, where the act has a way that stays inside its tier. */
	instead?: string | undefined;
	/** The resource as the caller holds it, where its name is not one (a binding naming no environment). */
	subject?: string | undefined;
}): string {
	const { kind, name, tier, act, reach, grantors, via, instead, subject } = input;
	// ISS-2397 c17 (FB-1880): nothing is queued for a person by this refusal, so none is said to wait
	const left =
		reach === "approval"
			? `${act} there needs a person, and nothing was written or queued for one: ${grantors} may make the change`
			: `${act} on it is not open to an agent: ${grantors} may change that`;
	return `${subject ?? `${kind} \`${name}\``} is ${tier} tier (${via}), and the act needs \`${act}\`, which this project's policy allows an agent there as \`${reach}\`; ${left}. What each tier allows and which resource is which tier, under the policy in force: GET /api/projects/:id/tiers (the project's \`${TIER_POLICY_SLUG}\` text, where it has written one).${instead ? ` ${instead}` : ""}`;
}

/** A tier policy refused where it is written or activated, among the teaching refusals. */
export const TIER_POLICY_REFUSAL_CODES = [
	"TIER_ALLOW_EXCEEDS_BOUNDARY",
	"TIER_ALLOW_CONTRADICTS",
	"TIER_POLICY_MALFORMED",
	"TIER_RESOURCE_UNKNOWN",
] as const;
export type TierPolicyRefusalCode = (typeof TIER_POLICY_REFUSAL_CODES)[number];

export const TIER_REFUSAL_CODES = [
	"TIER_ACT_EXCEEDS",
	"TIER_LOOSENING_NEEDS_PERSON",
] as const;
export type TierRefusalCode = (typeof TIER_REFUSAL_CODES)[number];

export const TIER_REFUSAL_STATUSES = {
	TIER_ACT_EXCEEDS: 403,
	TIER_LOOSENING_NEEDS_PERSON: 403,
} as const satisfies RefusalStatuses<TierRefusalCode>;

/** What a project declares about its resources: the document's environments and its tier policy. */
export interface TierFacts {
	/** The project document's environments, name to its own `tier` field. */
	environments: Readonly<Record<string, string>>;
	declared: NonNullable<PolicyTiers["declared"]>;
	allows: TierAllows;
}

export interface TierResource {
	kind: TierResourceKind;
	/** The resource's name; for a preview or secret, the environment it is on (null: every environment); for a box, its mode. */
	name: string | null;
	/** A server's own `environment` (dev, stg or prod), which declares its tier where the project declares none. */
	serverEnvironment?: string;
}

export interface TierRead {
	tier: ResourceTier;
	via: string;
}

/**
 * The tier a resource reads as: the project's own declaration first, then what the resource itself
 * declares (a server's environment, the document's environment `tier`), and the strictest tier for
 * anything left undeclared. A preview with no declaration of its own reads its environment's tier,
 * and a box with none reads as development.
 */
export function tierOfResource(
	resource: TierResource,
	facts: Pick<TierFacts, "environments" | "declared">,
): TierRead {
	const key = `${resource.kind}:${resource.name ?? "*"}`;
	const declared =
		resource.name === null ? undefined : facts.declared[key as keyof typeof facts.declared];
	if (declared) return { tier: declared, via: `declared in the tier policy as ${key}` };
	if (resource.kind === "box") {
		return {
			tier: UNDECLARED_BOX_TIER,
			via: `${key} is not declared, and a box reads as development unless it is declared otherwise`,
		};
	}
	if (resource.kind === "server" && resource.serverEnvironment !== undefined) {
		const tier = SERVER_ENVIRONMENT_TIER[resource.serverEnvironment];
		if (tier)
			return { tier, via: `a ${resource.serverEnvironment} machine` };
	}
	if (resource.kind === "preview" && resource.name !== null) {
		const { tier, via } = tierOfResource(
			{ kind: "environment", name: resource.name },
			facts,
		);
		return { tier, via: `a preview on ${resource.name}: ${via}` };
	}
	if (resource.kind !== "server" && resource.name !== null) {
		const own = facts.environments[resource.name];
		const tier = own === undefined ? undefined : DOCUMENT_TIER[own];
		if (tier)
			return { tier, via: `the project document declares ${resource.name} as ${own}` };
	}
	return {
		tier: STRICTEST_TIER,
		via: `${key} is not declared, so it reads as the strictest tier`,
	};
}

/** What the project's policy lets an agent do on this resource for this act. */
export function tierReachOf(
	resource: TierResource,
	act: TierAct,
	facts: TierFacts,
): TierRead & { reach: TierReach } {
	const read = tierOfResource(resource, facts);
	return { ...read, reach: facts.allows[read.tier][act] };
}

export function previewTierOn(
	name: string,
	facts: Pick<TierFacts, "environments" | "declared">,
): TierRead {
	const environment = tierOfResource({ kind: "environment", name }, facts);
	const preview = tierOfResource({ kind: "preview", name }, facts);
	return RESOURCE_TIERS.indexOf(environment.tier) >=
		RESOURCE_TIERS.indexOf(preview.tier)
		? environment
		: preview;
}
