// One declaration of a kept probe (REQ-36 BC-6, BC-12; ISS-469): the stored, replayable exercise of
// the running build a verdict on an observable criterion rests on, and the result it expects. Core's
// table CHECKs, the verdict door and its refusals read the shape from here, and the merge check that
// runs a claimed criterion's kept probe (`pnpm merge-check --probes`) reads the same one. Core runs
// no probe: a release closes on the agent's record (2026-11-01). Storing a probe never runs it.

import { z } from "zod";

/** `request`: an HTTP request to the running build. `command`: a program run beside it. */
export const PROBE_KINDS = ["request", "command"] as const;
export type ProbeKind = (typeof PROBE_KINDS)[number];

export const PROBE_METHODS = [
	"GET",
	"HEAD",
	"POST",
	"PUT",
	"PATCH",
	"DELETE",
	"OPTIONS",
] as const;

/**
 * Whose credential a request goes out with. A probe stores none: `replayer` says whoever replays it
 * attaches its own, `anonymous` that it is sent with none.
 */
export const PROBE_CALLERS = ["anonymous", "replayer"] as const;

/** The variable a replayer sets to the running build's origin before it runs a `command` probe. */
export const PROBE_ORIGIN_ENV = "FORGE_PROBE_ORIGIN" as const;

export const PROBE_LIMITS = {
	path: 2000,
	headers: 20,
	headerValue: 1000,
	body: 20_000,
	argv: 50,
	arg: 2000,
	includes: 20,
	include: 500,
	/** The stored probe as JSON text, which the table's CHECK holds too. */
	stored: 64_000,
} as const;

// a path on the build's own origin, so the same probe replays against whichever deployment serves it
const ORIGIN_PATH = /^\/(?!\/)\S*$/u;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/u;
// a service the project document declares on an environment (`environments.<name>.services`)
const SERVICE_NAME = /^[a-z][a-z0-9-]{0,62}$/u;
// a path inside the repository the build was made from: relative, and never climbing out of it
const IN_TREE_DIR = /^(?!.*(?:^|\/)\.\.(?:\/|$))[\w.@-]+(?:\/[\w.@-]+)*$/u;

const includesSchema = z
	.array(z.string().min(1).max(PROBE_LIMITS.include))
	.max(PROBE_LIMITS.includes);

const requestProbeSchema = z.strictObject({
	kind: z.literal("request"),
	request: z.strictObject({
		method: z.enum(PROBE_METHODS),
		path: z
			.string()
			.max(PROBE_LIMITS.path)
			.regex(
				ORIGIN_PATH,
				"a path on the running build's origin, starting with one `/` (no scheme or host)",
			),
		headers: z
			.record(
				z
					.string()
					.regex(HEADER_NAME, "a header name (letters, digits and `-`)"),
				z.string().min(1).max(PROBE_LIMITS.headerValue),
			)
			.refine((h) => Object.keys(h).length <= PROBE_LIMITS.headers, {
				message: `at most ${PROBE_LIMITS.headers} headers`,
			})
			.optional(),
		body: z.string().max(PROBE_LIMITS.body).optional(),
		as: z.enum(PROBE_CALLERS),
		/** The declared service that answers the path; absent, the production environment's own `url`. */
		service: z
			.string()
			.regex(
				SERVICE_NAME,
				"a service the project document declares (a lowercase slug)",
			)
			.optional(),
	}),
	expect: z.strictObject({
		status: z.number().int().min(100).max(599),
		bodyIncludes: includesSchema.optional(),
	}),
});

const commandProbeSchema = z.strictObject({
	kind: z.literal("command"),
	command: z.strictObject({
		argv: z
			.array(z.string().min(1).max(PROBE_LIMITS.arg))
			.min(1)
			.max(PROBE_LIMITS.argv),
		cwd: z
			.string()
			.regex(
				IN_TREE_DIR,
				"a directory inside the repository, relative to its root",
			)
			.optional(),
	}),
	expect: z.strictObject({
		exitCode: z.number().int().min(0).max(255),
		stdoutIncludes: includesSchema.optional(),
	}),
});

export const criterionProbeSchema = z.discriminatedUnion("kind", [
	requestProbeSchema,
	commandProbeSchema,
]);
export type CriterionProbe = z.infer<typeof criterionProbeSchema>;

/** What a forge-ops reading read: a pod's state, or a line of its log. */
export const OPS_READS = ["pod", "log"] as const;

export const OPS_READING_LIMITS = {
	reader: 200,
	target: 500,
	answer: 4000,
	build: 100,
} as const;

/**
 * A recorded forge-ops reading of the running build (ISS-2093 c12): who read it, when, what (a pod's
 * state or a log line, and which), the answer it gave, and the build it observed, which the verdict's
 * own identity must name. Where only an operator's read shows a criterion (a restart count, a log
 * line), it is the evidence a pass or short rests on. It is the reading itself, so nothing replays it
 * and it is never kept on the criterion: a later verdict sends its own probe or reading.
 */
const opsReadingSchema = z.strictObject({
	kind: z.literal("ops"),
	ops: z.strictObject({
		reader: z.string().trim().min(1).max(OPS_READING_LIMITS.reader),
		readAt: z.iso.datetime({
			offset: true,
			error: "when it was read, an ISO-8601 time such as 2026-12-31T08:00:00Z",
		}),
		read: z.enum(OPS_READS),
		target: z.string().trim().min(1).max(OPS_READING_LIMITS.target),
		answer: z.string().trim().min(1).max(OPS_READING_LIMITS.answer),
		build: z.string().trim().min(1).max(OPS_READING_LIMITS.build),
	}),
});
export type OpsReading = z.infer<typeof opsReadingSchema>;

/** What a verdict sends as its `probe`: a probe it keeps, or a recorded ops reading it rests on alone. */
export const verdictProbeSchema = z.discriminatedUnion("kind", [
	requestProbeSchema,
	commandProbeSchema,
	opsReadingSchema,
]);
export type VerdictProbe = z.infer<typeof verdictProbeSchema>;

/** The shape of an ops reading, in the words the verdict door's refusals say it. */
export const OPS_READING_SHAPE = `{ kind: "ops", ops: { reader: who read it, readAt: when (ISO-8601), read: "pod" | "log", target: the pod or log query read, answer: what it answered, build: the build it observed, the same commit sha, runtime ref or release version as the verdict's \`identity\` } }`;

export const PROBE_SHAPE = `{ kind: "request", request: { method, path: "/…" on the running build's origin, headers?, body?: text, as: "anonymous" | "replayer", service?: a service the environment declares }, expect: { status, bodyIncludes?: [text, …] } } or { kind: "command", command: { argv: [program, …args], cwd?: an in-tree directory }, expect: { exitCode, stdoutIncludes?: [text, …] } }; bodyIncludes and stdoutIncludes are lists of strings, never one string; a command reads the build's origin from ${PROBE_ORIGIN_ENV}, and a probe carries no credential; where only an operator's read shows the criterion, ${OPS_READING_SHAPE}`;

/** A probe as the criteria read answers it: what it runs, what it expects, and when it was kept. */
export type CriterionProbeView = CriterionProbe & {
	id: string;
	keptAt: string;
};

export const PROBE_REFUSAL_CODES = [
	/** The probe is not one of the two shapes; the refusal's path names the field. */
	"VERDICT_PROBE_SHAPE",
	/** The probe holds a credential, or a header that carries one. */
	"VERDICT_PROBE_SECRET",
	/** A pass or short on an observable criterion with no probe sent and none kept. */
	"VERDICT_PROBE_REQUIRED",
	/** A probe sent on a code property, which the review judges against the diff. */
	"VERDICT_PROBE_CODE_PROPERTY",
	/** A probe sent on a server-side criterion, which no replay reaches inside the running server (REQ-36 BC-21). */
	"VERDICT_PROBE_SERVER_SIDE",
	/** A request the origin it would be replayed against does not answer, or one whose origin is unknown. */
	"VERDICT_PROBE_ROUTE",
	/** An ops reading whose observed build is not the build the verdict names, or one read in the future. */
	"VERDICT_PROBE_OPS_BUILD",
] as const;
export type ProbeRefusalCode = (typeof PROBE_REFUSAL_CODES)[number];

/**
 * The production environment a request probe is replayed against, as the project document declares
 * it: its own `url`, its `services`, and `routes`, the path prefixes each service answers. The
 * `url` answers every path no service's prefix claims.
 */
export interface ProbeRouting {
	environment: string;
	url: string | null;
	services: Readonly<Record<string, string>>;
	routes: Readonly<Record<string, readonly string[]>> | null;
}

/** Whether `prefix` claims `path`: the path is the prefix, or continues it past a `/`. */
function claims(prefix: string, path: string): boolean {
	const bare = path.split(/[?#]/u)[0] ?? path;
	if (prefix.endsWith("/"))
		return bare.startsWith(prefix) || bare === prefix.slice(0, -1);
	return bare === prefix || bare.startsWith(`${prefix}/`);
}

/** The service whose longest prefix claims `path`, or null where the environment's `url` answers it. */
export function serviceRouting(
	path: string,
	routes: Readonly<Record<string, readonly string[]>>,
): { service: string; prefix: string } | null {
	let best: { service: string; prefix: string } | null = null;
	for (const [service, prefixes] of Object.entries(routes)) {
		for (const prefix of prefixes) {
			if (claims(prefix, path) && prefix.length > (best?.prefix.length ?? -1)) {
				best = { service, prefix };
			}
		}
	}
	return best;
}

/**
 * Why a request probe could not be replayed where it says, or null where the origin it resolves to
 * answers its path (ISS-470): a service the environment does not declare, an environment with
 * services but no `routes` (which origin answers a path is then unknown, and is never guessed from
 * the path), a path another origin answers, and an environment with no origin at all.
 */
export function probeRouteFault(
	request: { path: string; service?: string | undefined },
	routing: ProbeRouting,
): string | null {
	const env = `production environment \`${routing.environment}\``;
	const declared = Object.keys(routing.services);
	const { service, path } = request;
	if (service !== undefined && !declared.includes(service)) {
		const known =
			declared.length > 0
				? `it declares ${declared.join(", ")}`
				: "it declares none";
		return `${env} declares no service \`${service}\` (${known}); name one of those, or leave \`service\` out to use its \`url\``;
	}
	if (declared.length > 0 && routing.routes === null) {
		return `${env} declares services (${declared.join(", ")}) and no \`routes\`, so which origin answers \`${path}\` is not known; declare \`environments.${routing.environment}.routes\`, the path prefixes each service answers (for example { "${declared[0]}": ["/api"] })`;
	}
	const owner =
		routing.routes === null ? null : serviceRouting(path, routing.routes);
	if (service === undefined) {
		if (owner !== null) {
			return `\`${path}\` is answered by service \`${owner.service}\` (it routes \`${owner.prefix}\`), not by ${env}'s \`url\`; send \`service: "${owner.service}"\``;
		}
		if (routing.url === null) {
			return `${env} declares no \`url\`, so a probe naming no service has no origin to be replayed against`;
		}
		return null;
	}
	if (owner?.service === service) return null;
	const answeredBy =
		owner === null
			? `${env}'s \`url\`, which answers every path no service routes; leave \`service\` out`
			: `service \`${owner.service}\` (it routes \`${owner.prefix}\`); send \`service: "${owner.service}"\``;
	return `service \`${service}\` does not route \`${path}\`: it is answered by ${answeredBy}`;
}
