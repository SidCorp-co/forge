// REQ-149 (ISS-2147): the opt-in `security` block of a project's document, the finding record a
// check's script reports against, and the Forge-level IOC list the edge-log check reads. A project
// without the block runs no security check; Forge holds every secret and the block names it by ref.

import { z } from "zod";
import { supportReadSecretSchema } from "./support.js";
import type { RefusalStatuses } from "./refusal.js";

/** The one registry of checks a `security` block may name; a check is added here and nowhere else. */
export const SECURITY_CHECKS = [
	"dependency-audit",
	"secret-scan",
	"host-diff",
	"edge-log",
	"db-drift",
] as const;
export type SecurityCheck = (typeof SECURITY_CHECKS)[number];

const TARGET = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const securityCheckName = z.enum(SECURITY_CHECKS, {
	error: (iss) =>
		`"${String(iss.input)}" is no security check; the checks are ${SECURITY_CHECKS.join(", ")}`,
});

/** One check the project opts into, with the hosts or targets it reads. */
export const securityCheckEntrySchema = z.strictObject({
	check: securityCheckName,
	targets: z
		.array(
			z
				.string()
				.regex(
					TARGET,
					"a host or target name as forge-ops list_targets names it, never a URL or a credential",
				),
		)
		.min(1, "name at least one host or target the check reads")
		.max(50)
		.refine(
			(ts) => new Set(ts).size === ts.length,
			"two entries name one target; a target is named once",
		),
	/** The credentials the check reads with, by ref (`secret://<scope>/<name>`): a value is never written here. */
	secrets: z
		.array(supportReadSecretSchema)
		.max(5)
		.refine(
			(ss) => new Set(ss.map((x) => x.env)).size === ss.length,
			"two secrets share a variable; a variable is named once",
		)
		.optional(),
});

/** `security` on the project document: absent, the project runs no security check. */
export const securityConfigSchema = z.strictObject({
	checks: z
		.array(securityCheckEntrySchema)
		.min(1, "name at least one check, or drop the `security` block")
		.max(SECURITY_CHECKS.length)
		.refine(
			(cs) => new Set(cs.map((c) => c.check)).size === cs.length,
			"two entries name one check; a check is named once",
		),
});
export type SecurityConfig = z.infer<typeof securityConfigSchema>;

/** Codes a `security` block is refused by on the project-document write. */
export const SECURITY_CONFIG_REFUSAL_CODES = ["SECURITY_CHECK_UNKNOWN"] as const;

/** The code a schema issue under `security.checks[].check` is refused by: an unlisted check is an unknown check. */
export function securityRefusalCode(issue: {
	code: string;
	path: readonly PropertyKey[];
}): (typeof SECURITY_CONFIG_REFUSAL_CODES)[number] | null {
	return issue.code === "invalid_value" &&
		issue.path[0] === "security" &&
		issue.path[1] === "checks" &&
		issue.path.at(-1) === "check"
		? "SECURITY_CHECK_UNKNOWN"
		: null;
}

export const FINDING_STATES = ["new", "acknowledged"] as const;
export type FindingState = (typeof FINDING_STATES)[number];

export const FINDINGS_PER_REPORT_MAX = 200;

/** One finding a check's script reports: a stable fingerprint and a short line a person reads, never a secret. */
export const findingReportItemSchema = z.strictObject({
	fingerprint: z
		.string()
		.regex(
			/^\S{1,200}$/,
			"a fingerprint is one stable word of at most 200 characters, with no space, the same for the same finding on every firing",
		),
	summary: z.string().trim().min(1).max(500),
});

export const findingReportSchema = z.strictObject({
	check: securityCheckName,
	findings: z
		.array(findingReportItemSchema)
		.max(FINDINGS_PER_REPORT_MAX)
		.refine(
			(fs) => new Set(fs.map((f) => f.fingerprint)).size === fs.length,
			"a fingerprint is reported once in a report",
		),
});
export type FindingReport = z.infer<typeof findingReportSchema>;

export interface FindingView {
	id: string;
	check: SecurityCheck;
	fingerprint: string;
	summary: string;
	state: FindingState;
	firstSeenAt: string;
	lastSeenAt: string;
	acknowledgedBy: string | null;
	acknowledgedAt: string | null;
}

/** What a report answers: only `fresh` is a wake; `seen` and `acknowledged` are recorded and silent. */
export interface FindingReportOutcome {
	fresh: FindingView[];
	seen: number;
	acknowledged: number;
	wake: boolean;
}

/** The Forge-level indicators every project's edge-log and login checks read (REQ-149 BC-4). */
export const IOC_KINDS = ["net", "user_agent"] as const;
export const IOC_SCOPES = ["ssh", "log"] as const;
export const iocEntrySchema = z.strictObject({
	kind: z.enum(IOC_KINDS),
	/** `net`: a CIDR; `user_agent`: the exact string. */
	value: z.string().min(1).max(200),
	/** Where it is an indicator: `log` (web and edge logs), `ssh` (logins). */
	scopes: z.array(z.enum(IOC_SCOPES)).min(1),
});
export type IocEntry = z.infer<typeof iocEntrySchema>;

export const SECURITY_REFUSAL_CODES = [
	/** A report or read for a project whose document holds no `security` block: it runs nothing. */
	"SECURITY_NOT_ENABLED",
	/** A report for a check the project's `security` block does not name. */
	"SECURITY_CHECK_NOT_ENABLED",
	"SECURITY_REPORT_INVALID",
	"SECURITY_FINDING_NOT_FOUND",
	/** An acknowledgement of a finding already acknowledged. */
	"SECURITY_FINDING_ALREADY_ACKNOWLEDGED",
	"SECURITY_IOC_FILTER_INVALID",
] as const;
export type SecurityRefusalCode = (typeof SECURITY_REFUSAL_CODES)[number];

export const SECURITY_REFUSAL_STATUSES = {
	SECURITY_NOT_ENABLED: 409,
	SECURITY_CHECK_NOT_ENABLED: 409,
	SECURITY_REPORT_INVALID: 400,
	SECURITY_FINDING_NOT_FOUND: 404,
	SECURITY_FINDING_ALREADY_ACKNOWLEDGED: 409,
	SECURITY_IOC_FILTER_INVALID: 400,
} as const satisfies RefusalStatuses<SecurityRefusalCode>;
