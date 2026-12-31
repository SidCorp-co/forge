// A project's servers as a Forge object (ISS-1847, REQ-126): the catalogue of the machines a project
// owns, what each kind lets a master do on it and whether that needs an approval, and the refusals
// that keep a command on the project's own declared machines. The catalogue holds no secret: a key
// lives on the infra agent's host, never in a row, a view or a master's output (BC-8).

import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";
import {
	ORG_TIER_ALLOWS,
	type ResourceTier,
	SERVER_ENVIRONMENT_TIER,
	STRICTEST_TIER,
	type TierAct,
	type TierReach,
} from "./tiers.js";

/** What a machine runs: a docker host, a Kubernetes cluster, a Coolify instance, or a plain host. */
export const SERVER_KINDS = ["docker", "k8s", "coolify", "host"] as const;
export type ServerKind = (typeof SERVER_KINDS)[number];

/**
 * How the agent of a k8s machine reaches its cluster, declared as data on the machine: `direct_key` is
 * an out-of-cluster agent holding a kubeconfig and calling the API server, `in_cluster` an agent with
 * its own ServiceAccount inside the cluster. Core has one code path for both; the agent reads its own
 * config per cluster.
 */
export const SERVER_K8S_MODES = ["in_cluster", "direct_key"] as const;
export type ServerK8sMode = (typeof SERVER_K8S_MODES)[number];

/** `prod` is the one environment a write waits for the approval permission holder on (BC-6). */
export const SERVER_ENVIRONMENTS = ["dev", "stg", "prod"] as const;
export type ServerEnvironment = (typeof SERVER_ENVIRONMENTS)[number];

export const SERVER_LIMITS = { name: 60, role: 60, approvers: 20 } as const;

/** The lower-case name a command addresses a machine by, unique inside its project. */
export const SERVER_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** The actions a master can run on a machine; a read runs at once, a write is logged. */
export const SERVER_READ_ACTIONS = [
	"status",
	"logs",
	"events",
	"metrics",
	/** A named read the machine's operator listed (`migrate-status`, `app-env`): runs at once, the argv is the operator's. */
	"read",
	"data_read",
] as const;
export const SERVER_WRITE_ACTIONS = [
	"set_env",
	"set_command",
	"restart",
	"deploy",
	"backup_db",
	"rollback",
	"add_service",
	"remove_service",
] as const;
/**
 * Acts that wait for the approval permission holder on EVERY environment, dev and stg included, and
 * are never Auto-grantable: a shell into a workload, deleting a pod, scaling, deleting a resource.
 * Not in SERVER_WRITE_ACTIONS on purpose (Auto takes only that list); a read-only exec runs at once.
 */
export const SERVER_APPROVAL_ACTIONS = [
	"exec",
	"delete_pod",
	"scale",
	"delete",
] as const;
export type ServerApprovalAction = (typeof SERVER_APPROVAL_ACTIONS)[number];
export type ServerReadAction = (typeof SERVER_READ_ACTIONS)[number];
export type ServerWriteAction = (typeof SERVER_WRITE_ACTIONS)[number];
export type ServerAction =
	| ServerReadAction
	| ServerWriteAction
	| ServerApprovalAction;

/**
 * The history rows a scoped access grant leaves (BC-27, BC-28): one when a credential is issued,
 * one when it is revoked, one when a shell session under it ends (BC-15), and one when a machine's approver set changes (BC-6), one when a service's environment is set (lowering it from prod waits for approval, ISS-2280), and one per call a grantee makes through core's broker relay (`broker_deploy`, `broker_logs`, ISS-1960), and one per kind of call core refused before queueing it (`broker_denied`, ISS-1964: a record, never claimed). They are not orderable commands: the command door refuses them.
 */
export const SERVER_ACCESS_ACTIONS = [
	"grant_access",
	"revoke_access",
	"session",
	"set_approvers",
	"set_standing",
	"set_service_environment",
	"broker_deploy",
	"broker_logs",
	"broker_denied",
] as const;
export type ServerAccessAction = (typeof SERVER_ACCESS_ACTIONS)[number];

/**
 * Which kinds each read applies to. The agent has no events or metrics for a Coolify application or a
 * plain host, so core does not offer them there (agent and core agree: `servers-action-parity.test.ts`).
 */
const READ_ACTION_KINDS: Record<ServerReadAction, readonly ServerKind[]> = {
	status: ["docker", "k8s", "coolify", "host"],
	logs: ["docker", "k8s", "coolify", "host"],
	events: ["docker", "k8s"],
	metrics: ["docker", "k8s"],
	read: ["docker", "host"],
	data_read: ["k8s"],
};

/**
 * Which kinds each write action applies to. An action the agent refuses by name for a kind
 * (`AGENT_ACTION_UNSUPPORTED`) is not listed for it: Coolify has no start-command door the agent
 * uses (its backup and rollback run through the host docker the machine's shell names), a docker container's command
 * is its image's, and a plain host takes restart only.
 */
const WRITE_ACTION_KINDS: Record<
	ServerWriteAction | ServerApprovalAction,
	readonly ServerKind[]
> = {
	exec: ["docker", "k8s", "coolify"],
	delete_pod: ["k8s"],
	scale: ["k8s"],
	delete: ["k8s"],
	set_env: ["docker", "k8s", "coolify"],
	set_command: ["k8s"],
	restart: ["docker", "k8s", "coolify", "host"],
	deploy: ["docker", "k8s", "coolify", "host"],
	backup_db: ["docker", "k8s", "coolify"],
	rollback: ["docker", "k8s", "coolify"],
	add_service: ["docker"],
	remove_service: ["docker"],
};

export type ServerActionEntry = {
	action: ServerAction;
	/** False for a read. */
	writes: boolean;
	/** A write on `prod` waits for the project's approval permission holder; nothing else does. */
	needsApproval: boolean;
};

/** The actions a machine of this kind and environment offers, and which of them need an approval. */
export function serverActionsOf(
	kind: ServerKind,
	environment: ServerEnvironment,
	allows: Record<TierAct, TierReach> = ORG_TIER_ALLOWS[
		SERVER_ENVIRONMENT_TIER[environment] ?? STRICTEST_TIER
	],
): ServerActionEntry[] {
	return [
		...SERVER_READ_ACTIONS.filter((a) =>
			READ_ACTION_KINDS[a].includes(kind),
		).map((action) => ({
			action,
			writes: false,
			needsApproval: allows.read === "approval",
		})),
		...SERVER_WRITE_ACTIONS.filter(
			(a) =>
				WRITE_ACTION_KINDS[a].includes(kind) &&
				// a service is added or removed only off production
				!(environment === "prod" && (a === "add_service" || a === "remove_service")),
		).map((action) => ({
			action,
			writes: true,
			needsApproval: allows.write === "approval",
		})),
		...SERVER_APPROVAL_ACTIONS.filter((a) =>
			WRITE_ACTION_KINDS[a].includes(kind),
		).map((action) => ({
			action,
			writes: true,
			needsApproval: true,
		})),
	];
}

export const SERVER_REFUSAL_CODES = [
	"SERVER_PROJECT_UNDECLARED",
	"SERVER_OF_OTHER_PROJECT",
	"SERVER_UNKNOWN",
	"SERVER_NAME_TAKEN",
	"SERVER_HOLDER_NOT_MEMBER",
	"SERVER_APPROVER_NOT_MEMBER",
	"SERVER_APPROVER_NOT_IN_SET",
	"SERVER_NO_APPROVER",
	"SERVER_STANDING_SHARED",
	"SERVER_UPDATE_EMPTY",
	"SERVER_K8S_MODE_REQUIRED",
	"SERVER_MODE_NOT_K8S",
	"SERVER_ACTION_UNSUPPORTED",
	"SERVER_NO_INFRA_AGENT",
	"SERVER_COMMAND_PARAM_SECRET",
	"SERVER_COMMAND_PARAM_SHAPE",
	"SERVER_COMMAND_SECRET_UNKNOWN",
	"SERVER_COMMAND_ARGV_DENYLISTED",
	"SERVER_DATA_READ_UNLISTED",
	"SERVER_READ_UNDECLARED",
	"SERVER_READ_NOT_APPROVED",
	"SERVER_READ_NEEDS_NO_APPROVAL",
	"SERVER_COMMAND_VERSION_INVALID",
	"SERVER_COMMAND_UNKNOWN",
	"SERVER_COMMAND_NOT_WAITING",
	"SERVER_COMMAND_NOT_READY",
	"SERVER_COMMAND_NOT_RUNNING",
	"SERVER_COMMAND_SIGNATURE_MISMATCH",
	"SERVER_COMMAND_GRANT_ENDED",
	"SERVER_COMMAND_SELF_APPROVAL",
	"SERVER_AUTO_CELL_DENIED",
	"SERVER_AUTO_NOT_WAITING",
	"SERVER_AUTO_GRANTEE_NOT_MEMBER",
	"SERVER_AUTO_EXPIRY_INVALID",
	"SERVER_AUTO_GRANT_UNKNOWN",
	"SERVER_ACCESS_KIND_UNSUPPORTED",
	"SERVER_ACCESS_SCOPE_DENIED",
	"SERVER_ACCESS_APP_UNKNOWN",
	"SERVER_ACCESS_APP_OF_OTHER_PROJECT",
	"SERVER_ACCESS_EXPIRY_INVALID",
	"SERVER_ACCESS_UNKNOWN",
	"SERVER_ACCESS_NOT_WAITING",
	"SERVER_ACCESS_NOT_READY",
	"SERVER_ACCESS_NOT_ISSUING",
	"SERVER_ACCESS_SELF_APPROVAL",
	"SERVER_ACCESS_SIGNATURE_MISMATCH",
	"SERVER_ACCESS_REPORT_SECRET",
	"SERVER_ACCESS_NOT_DROPPABLE",
	"SERVER_ACCESS_REPORT_INVALID",
	"SERVER_SHELL_NOT_HELD",
	"SERVER_ACCESS_STANDING_INVALID",
	"SERVER_SESSION_UNKNOWN",
	"SERVER_SESSION_GRANT_NOT_ACTIVE",
	"SERVER_SESSION_NOT_OPEN",
	"SERVER_SESSION_TOO_LARGE",
	"SERVER_SESSION_LINE_UNKNOWN",
	"SERVER_SESSION_LINE_KIND",
	"SERVER_SESSION_LINE_NOT_PENDING",
	"SERVER_SESSION_LINE_NOT_RUNNING",
	"SERVER_SESSION_LINE_SIGNATURE_MISMATCH",
	"SERVER_SESSION_LINE_NOT_YOURS",
	"SERVER_SESSION_LINE_WRITES",
	"SERVER_COOLIFY_NO_CONNECTION",
	"SERVER_COOLIFY_APP_OF_OTHER_PROJECT",
	"SERVER_COOLIFY_ROUTE_NOT_PASSED",
	"SERVER_COOLIFY_WRITE_NOT_PASSED",
	"SERVER_SERVICE_UNKNOWN",
	"SERVER_SERVICE_OF_OTHER_PROJECT",
	"SERVER_SERVICE_REQUIRED",
	"SERVER_SERVICE_NAME_TAKEN",
	"SERVER_SERVICE_PROJECT_UNKNOWN",
	"SERVER_SERVICE_PROD_HELD",
	"SERVER_SERVICE_PROD_ACT_REFUSED",
	"SERVER_STDOUT_SECRET_REFUSED",
	"SERVER_SERVICE_LIFT_REFUSED",
	"SERVER_SERVICE_NOT_ADDED",
	"AGENT_BROKER_GRANT_UNKNOWN",
	"AGENT_BROKER_GRANT_NOT_APP_TOKEN",
	"AGENT_BROKER_GRANT_NOT_YOURS",
	"AGENT_BROKER_GRANT_NOT_ACTIVE",
	"AGENT_BROKER_GRANT_REVOKED",
	"AGENT_BROKER_GRANT_EXPIRED",
	"AGENT_BROKER_APP_DENIED",
	"AGENT_BROKER_OPERATION_DENIED",
] as const;
export type ServerRefusalCode = (typeof SERVER_REFUSAL_CODES)[number];

export const SERVER_REFUSAL_STATUSES = {
	SERVER_UNKNOWN: 404,
	SERVER_OF_OTHER_PROJECT: 403,
	SERVER_NAME_TAKEN: 409,
	SERVER_APPROVER_NOT_MEMBER: 409,
	SERVER_APPROVER_NOT_IN_SET: 403,
	SERVER_NO_APPROVER: 403,
	SERVER_STANDING_SHARED: 409,
	SERVER_COMMAND_UNKNOWN: 404,
	SERVER_COMMAND_NOT_WAITING: 409,
	SERVER_COMMAND_NOT_READY: 409,
	SERVER_COMMAND_SECRET_UNKNOWN: 409,
	SERVER_READ_UNDECLARED: 404,
	SERVER_READ_NOT_APPROVED: 409,
	SERVER_READ_NEEDS_NO_APPROVAL: 409,
	SERVER_COMMAND_NOT_RUNNING: 409,
	SERVER_COMMAND_SIGNATURE_MISMATCH: 403,
	SERVER_COMMAND_GRANT_ENDED: 409,
	SERVER_COMMAND_SELF_APPROVAL: 403,
	SERVER_AUTO_CELL_DENIED: 403,
	SERVER_AUTO_GRANT_UNKNOWN: 404,
	SERVER_ACCESS_SCOPE_DENIED: 403,
	SERVER_ACCESS_APP_UNKNOWN: 404,
	SERVER_ACCESS_APP_OF_OTHER_PROJECT: 403,
	SERVER_ACCESS_UNKNOWN: 404,
	SERVER_ACCESS_NOT_WAITING: 409,
	SERVER_ACCESS_NOT_READY: 409,
	SERVER_ACCESS_NOT_ISSUING: 409,
	SERVER_ACCESS_NOT_DROPPABLE: 409,
	SERVER_SHELL_NOT_HELD: 403,
	SERVER_SESSION_UNKNOWN: 404,
	SERVER_SESSION_GRANT_NOT_ACTIVE: 409,
	SERVER_SESSION_NOT_OPEN: 409,
	SERVER_SESSION_TOO_LARGE: 409,
	SERVER_SESSION_LINE_UNKNOWN: 404,
	SERVER_SESSION_LINE_KIND: 409,
	SERVER_SESSION_LINE_NOT_PENDING: 409,
	SERVER_SESSION_LINE_NOT_RUNNING: 409,
	SERVER_SESSION_LINE_SIGNATURE_MISMATCH: 403,
	SERVER_SESSION_LINE_NOT_YOURS: 403,
	SERVER_COOLIFY_NO_CONNECTION: 409,
	SERVER_COOLIFY_APP_OF_OTHER_PROJECT: 403,
	SERVER_COOLIFY_ROUTE_NOT_PASSED: 403,
	SERVER_COOLIFY_WRITE_NOT_PASSED: 403,
	SERVER_ACCESS_SELF_APPROVAL: 403,
	SERVER_ACCESS_SIGNATURE_MISMATCH: 403,
	SERVER_SERVICE_UNKNOWN: 404,
	SERVER_SERVICE_OF_OTHER_PROJECT: 403,
	SERVER_SERVICE_NAME_TAKEN: 409,
	SERVER_SERVICE_PROJECT_UNKNOWN: 404,
	SERVER_SERVICE_PROD_HELD: 403,
	SERVER_SERVICE_PROD_ACT_REFUSED: 403,
	SERVER_STDOUT_SECRET_REFUSED: 403,
	SERVER_SERVICE_LIFT_REFUSED: 403,
	SERVER_SERVICE_NOT_ADDED: 409,
	AGENT_BROKER_GRANT_UNKNOWN: 404,
	AGENT_BROKER_GRANT_NOT_APP_TOKEN: 409,
	AGENT_BROKER_GRANT_NOT_YOURS: 403,
	AGENT_BROKER_GRANT_NOT_ACTIVE: 409,
	AGENT_BROKER_GRANT_REVOKED: 409,
	AGENT_BROKER_GRANT_EXPIRED: 409,
	AGENT_BROKER_APP_DENIED: 403,
	AGENT_BROKER_OPERATION_DENIED: 403,
} as const satisfies RefusalStatuses<ServerRefusalCode>;

const nameField = z
	.string()
	.trim()
	.min(1)
	.max(SERVER_LIMITS.name)
	.regex(SERVER_NAME_PATTERN);
/** The machine's approver set (BC-6): who of the servers.approve holders may decide its approvals; empty keeps the project-wide permission. */
const approverIdsField = z.array(z.uuid()).max(SERVER_LIMITS.approvers);
const roleField = z.string().trim().min(1).max(SERVER_LIMITS.role);

/** `POST /api/projects/:id/servers`: declare a machine of this project. */
export const serverCreateRequestSchema = z.strictObject({
	name: nameField,
	role: roleField,
	kind: z.enum(SERVER_KINDS),
	environment: z.enum(SERVER_ENVIRONMENTS),
	holderId: z.uuid().nullable().optional(),
	approverIds: approverIdsField.optional(),
	mode: z.enum(SERVER_K8S_MODES).optional(),
	standingFullRights: z.boolean().optional(),
});
export type ServerCreateRequest = z.infer<typeof serverCreateRequestSchema>;
export const SERVER_CREATE_SHAPE = `{ name: lower-case letters, digits and dashes (1 to ${SERVER_LIMITS.name}), role: what it runs, kind: ${SERVER_KINDS.join(" | ")}, environment: ${SERVER_ENVIRONMENTS.join(" | ")}, holderId?: a project member's user uuid, approverIds?: member uuids, the only deciders of its approvals (empty: nobody may approve on it, SERVER_NO_APPROVER), mode: ${SERVER_K8S_MODES.join(" | ")} for a k8s machine and for no other, standingFullRights?: true only on a machine that holds one project }`;

/** `PATCH /api/projects/:id/servers/:server`: the fields it changes, at least one. */
export const serverUpdateRequestSchema = z.strictObject({
	role: roleField.optional(),
	kind: z.enum(SERVER_KINDS).optional(),
	environment: z.enum(SERVER_ENVIRONMENTS).optional(),
	holderId: z.uuid().nullable().optional(),
	approverIds: approverIdsField.optional(),
	mode: z.enum(SERVER_K8S_MODES).nullable().optional(),
	standingFullRights: z.boolean().optional(),
});
export type ServerUpdateRequest = z.infer<typeof serverUpdateRequestSchema>;
export const SERVER_UPDATE_SHAPE =
	"{ role?, kind?, environment?, holderId?: user uuid or null, approverIds?: member uuids or [] (admin only), mode?: in_cluster | direct_key (null when the kind stops being k8s), standingFullRights?: boolean (admin only; true only on a machine holding one project) } with at least one field";

/** `POST /api/projects/:id/servers/resolve`: whether a command may address this machine. */
export const serverResolveRequestSchema = z.strictObject({
	server: z.string().trim().min(1).max(SERVER_LIMITS.name),
	service: nameField.optional(),
});
export type ServerResolveRequest = z.infer<typeof serverResolveRequestSchema>;
export const SERVER_RESOLVE_SHAPE =
	"{ server: the machine's name, service?: a service of this project on it (needed when the project has several there) }";

/**
 * A service is what runs inside a machine (a Kubernetes deployment or namespace, a Coolify
 * application) and belongs to exactly one project. A command is ordered for a service and runs only
 * if the service belongs to the commanding project; the machine itself belongs to the project
 * responsible for it, which an alert that names only the machine is filed on.
 */
export type ServerServiceView = {
	id: string;
	name: string;
	projectId: string;
	projectSlug: string;
	environment: ServerEnvironment | null;
	actions: ServerActionEntry[];
};

/** `POST /api/projects/:id/servers/:server/services`: `:id` is the machine's responsible project; `projectId` owns the service. */
export const serverServiceCreateSchema = z.strictObject({
	name: nameField,
	projectId: z.uuid(),
	environment: z.enum(SERVER_ENVIRONMENTS).optional(),
});
export type ServerServiceCreateRequest = z.infer<
	typeof serverServiceCreateSchema
>;
export const SERVER_SERVICE_CREATE_SHAPE = `{ name: the service's lower-case name on this machine, projectId: the project that owns it, environment?: ${SERVER_ENVIRONMENTS.join(" | ")}, what the service serves (left out, its commands read the environment as unknown and take the machine's tier) }`;

export const serverServiceUpdateSchema = z.strictObject({
	environment: z.enum(SERVER_ENVIRONMENTS),
});
export type ServerServiceUpdateRequest = z.infer<
	typeof serverServiceUpdateSchema
>;
export const SERVER_SERVICE_UPDATE_SHAPE = `{ environment: ${SERVER_ENVIRONMENTS.join(" | ")} } (lowering a prod service waits for a holder of servers.approve: the answer is 202 with the waiting command)`;

export type ServerView = {
	id: string;
	/** The project responsible for the machine: where an alert naming only the machine is filed. */
	projectId: string;
	projectSlug: string;
	/** The services the reading project may see: all of them for the responsible project, its own for any other. */
	services: ServerServiceView[];
	name: string;
	role: string;
	kind: ServerKind;
	/** How a k8s machine's agent reaches the cluster; null for any other kind. */
	mode: ServerK8sMode | null;
	environment: ServerEnvironment;
	/** The tier core reads the machine as: the project's declaration, else its environment's (ISS-2034). */
	tier: ResourceTier;
	holder: { id: string; name: string } | null;
	/** Who may decide this machine's approvals; empty when no one may decide (SERVER_NO_APPROVER); null where the reading project is not the machine's own. */
	approvers: { id: string; name: string }[] | null;
	/** The machine holds one project and declares its agent's standing full rights; never true on a shared machine. */
	standingFullRights: boolean;
	agentSeenAt: string | null;
	agentHeld: boolean;
	/** What a master may run on it, and which of that waits for an approval under its project's tier policy. */
	actions: ServerActionEntry[];
	createdAt: string;
	updatedAt: string;
};

/** A machine's few figures as percent used, read from the responsible project's monitoring connection; a figure is null where the server has no series for it. */
export type ServerMetrics = {
	cpu: number | null;
	memory: number | null;
	disk: number | null;
	/**
	 * Set where the connection could not be read at all: `permission_lost` is a refusal of the
	 * connection's own credential (a lost permission to mend, not an incident on the machine),
	 * `unreachable` and `failed` are the monitoring server's. The figures are then null.
	 */
	unreadable?: {
		kind: "permission_lost" | "unreachable" | "failed";
		detail: string;
	};
};
/** Why a machine's page has no figures: no monitoring connection is bound, or the connection holds no series for the machine. */
export type ServerMetricsReason = "not_connected" | "no_figures";
/** `metrics` is null where the responsible project binds no monitoring connection; `reason` then says so, and also where every figure is null. */
export type ServerMetricsResponse = {
	metrics: ServerMetrics | null;
	reason?: ServerMetricsReason;
	/** With a `reason`: what is not declared and who owes it, in one sentence. */
	owed?: string;
};

export type ServerListResponse = { servers: ServerView[] };
export type ServerResolveResponse = {
	server: ServerView;
	service: ServerServiceView;
};

// ---- Commands: the history ledger and the approval gate (ISS-1847, REQ-126 BC-4..7, BC-15) ----

/**
 * Where a command stands. A read and a write on dev or stg are `approved` the moment core signs them;
 * a write on prod is `waiting_approval` until the project's approval permission holder decides, unless
 * the orderer holds an Auto grant for its cell. `running` is claimed by the infra agent, once.
 */
export const SERVER_COMMAND_STATES = [
	"waiting_approval",
	"approved",
	"rejected",
	"running",
	"succeeded",
	"failed",
] as const;
export type ServerCommandState = (typeof SERVER_COMMAND_STATES)[number];

/** How a command came to run: at once (read, dev, stg), by a person's approval, or under an Auto grant. */
export const SERVER_COMMAND_MODES = ["immediate", "approved", "auto"] as const;
export type ServerCommandMode = (typeof SERVER_COMMAND_MODES)[number];

export const SERVER_COMMAND_LIMITS = {
	paramsBytes: 8192,
	resultChars: 4000,
	note: 200,
	list: 200,
} as const;

/** The tag a versioned deploy takes: the docker registry's tag grammar (ISS-1943), `latest` excepted by `isServerDeployTag`. */
export const SERVER_DEPLOY_TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
/** A deploy and its rollback name one image, so the mutable tag `latest` is no deploy tag. */
export function isServerDeployTag(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value !== "latest" &&
		SERVER_DEPLOY_TAG_PATTERN.test(value)
	);
}

/** Where a secret is, never the secret: `secret://<name>` on the machine, `secret://<scope>/<name>` in the project (handed over at claim). */
export const SERVER_SECRET_REFERENCE_PATTERN =
	/^secret:\/\/(?:[A-Za-z0-9][A-Za-z0-9._-]{0,79}|[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62})$/;
export function isServerSecretReference(value: string): boolean {
	return SERVER_SECRET_REFERENCE_PATTERN.test(value);
}

export const SERVER_PROJECT_SECRET_PATTERN =
	/^secret:\/\/[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/;
export function isServerProjectSecret(value: string): boolean {
	return SERVER_PROJECT_SECRET_PATTERN.test(value);
}

export const SERVER_AUTO_LIMITS = { maxDays: 90 } as const;

const jsonObject = z.record(z.string().min(1).max(120), z.unknown());

/** `POST /api/projects/:id/servers/commands`: order a named command on one of the project's machines. */
const secretSegment = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);

/** The project secret an exec order's stdout is stored to; `project` defaults to the ordering one. */
export const serverStdoutSecretSchema = z.strictObject({
	project: z.uuid().optional(),
	scope: secretSegment,
	name: secretSegment,
});
export type ServerStdoutSecret = z.infer<typeof serverStdoutSecretSchema>;

export const serverCommandRequestSchema = z.strictObject({
	server: z.string().trim().min(1).max(SERVER_LIMITS.name),
	service: nameField.optional(),
	action: z.enum([
		...SERVER_READ_ACTIONS,
		...SERVER_WRITE_ACTIONS,
		...SERVER_APPROVAL_ACTIONS,
	]),
	params: jsonObject.optional(),
	stdoutSecret: serverStdoutSecretSchema.optional(),
});
export type ServerCommandRequest = z.infer<typeof serverCommandRequestSchema>;
export const SERVER_COMMAND_SHAPE = `{ server: the machine's name, service?: this project's service on it (needed when it has several there), action: ${[...SERVER_READ_ACTIONS, ...SERVER_WRITE_ACTIONS, ...SERVER_APPROVAL_ACTIONS].join(" | ")} (the last four wait for approval on every environment and take no Auto grant, except an exec whose argv only reads, which runs at once; a set_command whose argv can write waits the same way), params?: exactly the typed fields of that action on that kind (a target, a number, a version tag, an image reference; set_env values typed; set_command and exec argv any command with no credential in it, migrate:fresh, migrate:reset, migrate:refresh, db:wipe and rm -r on / refused in every form); no free text, stdoutSecret?: { project?, scope, name } (an exec only: its stdout is stored to that project secret, which you must be able to write, and the history keeps exit code, byte length and sha8 alone) }`;

/** `POST .../commands/:command/approve` and `/reject`. */
export const serverCommandDecisionSchema = z.strictObject({
	note: z.string().trim().min(1).max(SERVER_COMMAND_LIMITS.note).optional(),
});
export type ServerCommandDecision = z.infer<typeof serverCommandDecisionSchema>;
export const SERVER_COMMAND_DECISION_SHAPE =
	"{ note?: a reason in prose, up to 200 characters; a value, a token or a credential is refused }";

/** `POST .../commands/:command/report`: what the infra agent saw and did, with the signature it claimed the command under. */
export const serverCommandReportSchema = z.strictObject({
	signature: z.string().regex(/^[0-9a-f]{64}$/),
	ok: z.boolean(),
	before: jsonObject.nullable().optional(),
	after: jsonObject.nullable().optional(),
	result: z.string().trim().min(1).max(SERVER_COMMAND_LIMITS.resultChars),
	exitCode: z.number().int().min(-1).max(255).optional(),
	/** Only for an order carrying `stdoutSecret`: what the process printed, stored and never kept in the history. */
	stdout: z.string().max(16_384).optional(),
});
export type ServerCommandReport = z.infer<typeof serverCommandReportSchema>;
export const SERVER_COMMAND_REPORT_SHAPE =
	"{ signature: the 64 hex characters the claim returned, ok: boolean, before?: object, after?: object, result: what happened, up to 4000 characters, exitCode?: the exit code of the process it started, -1 to 255, stdout?: what it printed, only for an order whose params carry stdoutSecret, up to 16384 characters }";

export type ServerCommandView = {
	id: string;
	projectId: string;
	server: string;
	/** The service the command was ordered for; null for a command that predates services or a machine-level one. */
	service: string | null;
	environment: ServerEnvironment;
	serviceEnvironment: ServerEnvironment | "unknown";
	action: ServerAction | ServerAccessAction;
	params: Record<string, unknown>;
	state: ServerCommandState;
	mode: ServerCommandMode;
	/** Who ordered it: a person or an agent account. */
	actor: {
		id: string | null;
		name: string | null;
		agency: "human" | "agent" | null;
	};
	approver: { id: string; name: string } | null;
	decisionNote: string | null;
	grantId: string | null;
	before: Record<string, unknown> | null;
	after: Record<string, unknown> | null;
	result: string | null;
	exitCode: number | null;
	read: string | null;
	createdAt: string;
	decidedAt: string | null;
	finishedAt: string | null;
};
/** `nextCursor` is the opaque `before` that reads the page after this one; null when this page reaches the oldest row. */
export type ServerCommandListResponse = {
	commands: ServerCommandView[];
	nextCursor: string | null;
};
export type ServerCommandResponse = { command: ServerCommandView };
/** What a claim tells the agent of the machine it runs on: its declared standing full rights and how many projects it carries. */
export type ServerMachineStanding = {
	standingFullRights: boolean;
	projects: number;
};
/** What a claim hands the infra agent: the command and the signature core made over it. */
export type ServerCommandClaimResponse = {
	command: ServerCommandView;
	signature: string;
	machine: ServerMachineStanding;
	values?: Record<string, string>;
};

export const serverCommandListQuerySchema = z.strictObject({
	server: z.string().trim().min(1).max(SERVER_LIMITS.name).optional(),
	state: z.enum(SERVER_COMMAND_STATES).optional(),
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(SERVER_COMMAND_LIMITS.list)
		.optional(),
	/** The `nextCursor` of the page before: reads the rows older than it. */
	before: z
		.string()
		.regex(/^[A-Za-z0-9_-]{20,120}$/)
		.optional(),
});
export const SERVER_COMMAND_LIST_SHAPE = `?server=<name>&state=${SERVER_COMMAND_STATES.join("|")}&limit=1..${SERVER_COMMAND_LIMITS.list}&before=<the nextCursor of the previous page>`;

// ---- Auto grants: a prod write that skips the per-command approval, for one agent and a while ----

/**
 * `POST /api/projects/:id/servers/auto-grants`: the cell (environment x action) switches from
 * Waiting-approval to Auto for one grantee until `expiresAt`, held to the `server` and `service` named,
 * or to every machine of the cell with neither. A machine that is not the project's own is a Deny cell
 * that never becomes Auto (BC-26).
 */
export const serverAutoGrantRequestSchema = z.strictObject({
	environment: z.enum(SERVER_ENVIRONMENTS),
	/** An approval act, and host root, are accepted here only to be refused by name: neither is ever Auto. */
	action: z.enum([
		...SERVER_WRITE_ACTIONS,
		...SERVER_APPROVAL_ACTIONS,
		"root_session",
	]),
	granteeId: z.uuid(),
	expiresAt: z.iso.datetime({ offset: true }),
	server: z.string().trim().min(1).max(SERVER_LIMITS.name).optional(),
	service: nameField.optional(),
});
export type ServerAutoGrantRequest = z.infer<
	typeof serverAutoGrantRequestSchema
>;
export const SERVER_AUTO_GRANT_SHAPE = `{ environment: prod, action: ${SERVER_WRITE_ACTIONS.join(" | ")}, granteeId: a project member's user uuid, expiresAt: an ISO time within ${SERVER_AUTO_LIMITS.maxDays} days, server?: the machine's name (left out, every machine of the project's cell), service?: this project's service on that machine (needed when it has several there) }`;

export type ServerAutoGrantView = {
	id: string;
	projectId: string;
	environment: ServerEnvironment;
	action: ServerWriteAction;
	server: string | null;
	service: string | null;
	grantee: { id: string; name: string };
	grantedBy: { id: string; name: string } | null;
	expiresAt: string;
	/** `active` is the only state a command may run under. */
	state: "active" | "expired" | "revoked";
	revokedAt: string | null;
	createdAt: string;
};
export type ServerAutoGrantListResponse = { grants: ServerAutoGrantView[] };
export type ServerAutoGrantResponse = { grant: ServerAutoGrantView };
export const serverAutoGrantListQuerySchema = z.strictObject({
	all: z.enum(["true", "false"]).optional(),
	/** `true` lists only the grants the caller holds: a grantee's own list. */
	mine: z.enum(["true", "false"]).optional(),
});
export const SERVER_AUTO_GRANT_LIST_SHAPE =
	"?all=true to include expired and revoked grants, ?mine=true for the grants you hold";

// ---- Scoped access grants: a credential for one database or named apps, minted on the host ----

/**
 * What a scoped grant lets its grantee do. `db_readonly` is a read-only account on one database of a
 * machine; `app_token` is a token that deploys and reads the logs of the apps it names, nothing else.
 * Core keeps the kind, the scope and an opaque handle of the credential; the value is minted by the
 * infra agent on its host and handed to the grantee there, so core never holds, logs or prints it.
 * `ssh_cert` (BC-18) is a certificate for a public key the person passes, signed by the CA key the
 * infra agent holds on its host, valid one hour for one login; a certificate is public, so the agent
 * reports it whole and the grantee reads it from Forge. An `ssh_cert` may stand for N days
 * (`standingDays`): while the grant stands and is not revoked, core asks for a fresh hour certificate
 * before the last ends, so the grantee reads the current one from Forge and nothing long-lived is
 * ever signed. `root_session` is host root for one approved, short session on a machine (shared
 * hosts above all): it holds no credential, it is the approval that lets a recorded session open as root.
 */
export const SERVER_ACCESS_KINDS = [
	"db_readonly",
	"app_token",
	"ssh_cert",
	"root_session",
] as const;
export type ServerAccessKind = (typeof SERVER_ACCESS_KINDS)[number];

/** The operations an `app_token` may carry; any other is out of scope. */
export const SERVER_APP_OPERATIONS = ["deploy", "logs"] as const;
export type ServerAppOperation = (typeof SERVER_APP_OPERATIONS)[number];

/** The machine kinds each access kind can be minted on. */
export const SERVER_ACCESS_KIND_SERVERS: Record<
	ServerAccessKind,
	readonly ServerKind[]
> = {
	db_readonly: ["docker"],
	app_token: ["coolify"],
	ssh_cert: ["host", "docker"],
	root_session: ["host", "docker", "coolify", "k8s"],
};

export const SERVER_ACCESS_LIMITS = {
	maxDays: 30,
	apps: 10,
	database: 63,
	/** How long an SSH certificate lasts, from the request. */
	sshCertMinutes: 60,
	/** How long a root session lasts at most, from the request. */
	rootSessionMinutes: 60,
	/** A certificate is renewed when this few minutes of it remain. */
	renewBeforeMinutes: 10,
	sshPublicKey: 1200,
	sshPrincipal: 32,
	certificate: 6000,
	reason: SERVER_COMMAND_LIMITS.note,
} as const;

export const SERVER_ACCESS_STATES = [
	"waiting_approval",
	"approved",
	"rejected",
	"issuing",
	"active",
	"failed",
] as const;
export type ServerAccessState = (typeof SERVER_ACCESS_STATES)[number];

/** `scope` is checked by core against the kind, so an out-of-scope request is refused naming what is out. */
export const serverAccessRequestSchema = z.strictObject({
	server: z.string().trim().min(1).max(SERVER_LIMITS.name),
	/** This project's service on the machine; needed when it has several there. */
	service: nameField.optional(),
	kind: z.enum(SERVER_ACCESS_KINDS),
	scope: z.record(z.string().min(1).max(60), z.unknown()),
	/** Required for every kind but `ssh_cert`, whose certificate always lasts the hour from the request. */
	expiresAt: z.iso.datetime({ offset: true }).optional(),
	/** An `ssh_cert` only: the days the grant stands, its hour certificate renewed meanwhile. */
	standingDays: z.number().int().min(1).max(30).optional(),
});
export type ServerAccessRequest = z.infer<typeof serverAccessRequestSchema>;
export const SERVER_ACCESS_REQUEST_SHAPE = `{ server: the machine's name, service?: this project's service on it (needed when it has several there), kind: ${SERVER_ACCESS_KINDS.join(" | ")}, scope: db_readonly { database: one database's name } | app_token { apps: 1 to ${SERVER_ACCESS_LIMITS.apps} application names, operations?: ${SERVER_APP_OPERATIONS.join(" and/or ")} }, expiresAt: an ISO time within ${SERVER_ACCESS_LIMITS.maxDays} days (not taken for ssh_cert, whose scope is { publicKey: one OpenSSH public key line, principal: the login on the machine } and which lasts ${SERVER_ACCESS_LIMITS.sshCertMinutes} minutes, renewed for standingDays: 1 to 30 when given) | root_session { reason: why host root is needed, prose of two words at least and up to ${SERVER_ACCESS_LIMITS.reason} characters, where an issue key, a date (2026-12-28 or 28/12), a version, a short number and a lower-case name (crm_app) are taken and a token, a URL or a credential is refused } (waits for approval, ends within ${SERVER_ACCESS_LIMITS.rootSessionMinutes} minutes, opened with POST /api/projects/<id>/servers/sessions { grantId }; an agent is refused one on a host machine, where core runs no session line, and orders POST /api/projects/<id>/servers/commands instead) }`;

/** What the infra agent reports after minting: an opaque handle and where the grantee reads it, never the credential. */
export const SERVER_ACCESS_HANDLE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/;
export const SERVER_ACCESS_PATH_PATTERN = /^\/[A-Za-z0-9._/-]{1,199}$/;
export const serverAccessReportSchema = z.strictObject({
	signature: z.string().regex(/^[0-9a-f]{64}$/),
	ok: z.boolean(),
	handle: z.string().regex(SERVER_ACCESS_HANDLE_PATTERN).optional(),
	handoffPath: z.string().regex(SERVER_ACCESS_PATH_PATTERN).optional(),
	/** An `ssh_cert`'s certificate, one OpenSSH line; public, so it is carried whole. */
	certificate: z
		.string()
		.trim()
		.min(1)
		.max(SERVER_ACCESS_LIMITS.certificate)
		.optional(),
	result: z.string().trim().min(1).max(SERVER_COMMAND_LIMITS.resultChars),
});
export type ServerAccessReport = z.infer<typeof serverAccessReportSchema>;
export const SERVER_ACCESS_REPORT_SHAPE =
	"{ signature: the 64 hex characters the claim returned, ok: boolean, handle?: the credential's opaque name, handoffPath?: the absolute path on the host where the grantee reads it, certificate?: the signed certificate line of an ssh_cert, result: what happened }";

export const serverAccessDroppedSchema = z.strictObject({
	ok: z.boolean(),
	result: z.string().trim().min(1).max(SERVER_COMMAND_LIMITS.resultChars),
});
export type ServerAccessDropped = z.infer<typeof serverAccessDroppedSchema>;
export const SERVER_ACCESS_DROPPED_SHAPE =
	"{ ok: boolean, result: what happened to the credential on the host }";

export type ServerAccessGrantView = {
	id: string;
	projectId: string;
	server: string;
	environment: ServerEnvironment;
	kind: ServerAccessKind;
	scope: Record<string, unknown>;
	grantee: { id: string; name: string };
	approver: { id: string; name: string } | null;
	decisionNote: string | null;
	/** `active` is the only state its credential works in. */
	state: ServerAccessState | "expired" | "revoked";
	/** The credential's opaque name and where it is read on the host; never its value. */
	handle: string | null;
	handoffPath: string | null;
	/** An `ssh_cert`'s signed certificate; public material, null for every other kind and until it is issued. */
	certificate: string | null;
	result: string | null;
	expiresAt: string;
	issuedAt: string | null;
	revokedAt: string | null;
	droppedAt: string | null;
	createdAt: string;
	/** A standing ssh_cert: the day it stops being renewed, and the chain its renewals share. */
	standing: { until: string; chainId: string } | null;
	use: string | null;
};
export type ServerAccessGrantListResponse = { grants: ServerAccessGrantView[] };
export type ServerAccessGrantResponse = { grant: ServerAccessGrantView };
/** A claim hands the infra agent the grant to mint and the signature core made over it. */
export type ServerAccessClaimResponse = {
	grant: ServerAccessGrantView;
	signature: string;
};

export const serverAccessListQuerySchema = z.strictObject({
	state: z.enum(SERVER_ACCESS_STATES).optional(),
	/** `pending` lists issued credentials whose grant ended and that the agent has not yet dropped. */
	drop: z.enum(["pending"]).optional(),
	/** `true` lists only the grants the caller holds: a grantee's own list. */
	mine: z.enum(["true", "false"]).optional(),
});
export const SERVER_ACCESS_LIST_SHAPE = `?state=${SERVER_ACCESS_STATES.join("|")}&drop=pending&mine=true`;

// ---- The broker relay: a grantee's deploy or logs call, queued by core for the infra agent (ISS-1960) ----

/** The lines a `logs` call may ask for. */
export const SERVER_BROKER_TAIL = { min: 1, max: 500, default: 100 } as const;

export const serverBrokerDeploySchema = z.strictObject({
	/** The active `app_token` grant the call is made under; the caller must be its grantee. */
	grantId: z.uuid(),
});
export type ServerBrokerDeploy = z.infer<typeof serverBrokerDeploySchema>;
export const SERVER_BROKER_DEPLOY_SHAPE =
	"{ grantId: the uuid of your active app_token grant that names this app and the deploy operation }";

export const serverBrokerLogsQuerySchema = z.strictObject({
	grantId: z.uuid(),
	tail: z.coerce
		.number()
		.int()
		.min(SERVER_BROKER_TAIL.min)
		.max(SERVER_BROKER_TAIL.max)
		.optional(),
});
export type ServerBrokerLogsQuery = z.infer<typeof serverBrokerLogsQuerySchema>;
export const SERVER_BROKER_LOGS_SHAPE = `?grantId=<your active app_token grant that names this app and the logs operation>&tail=${SERVER_BROKER_TAIL.min}..${SERVER_BROKER_TAIL.max} (default ${SERVER_BROKER_TAIL.default})`;

/** What a relayed call answers: finished (succeeded or failed) with the agent's reply, or still waiting for the agent. */
export type ServerBrokerCallView = {
	commandId: string;
	app: string;
	operation: ServerAppOperation;
	state: ServerCommandState;
	/** What the agent reported (the deploy answer, or the log tail); null while the call waits. */
	result: string | null;
	finishedAt: string | null;
};

// ---- Shell sessions: what was typed and what came back, scrubbed before it is stored (BC-15) ----

export const SERVER_SESSION_STATES = ["open", "closed", "cut"] as const;
export type ServerSessionState = (typeof SERVER_SESSION_STATES)[number];

export const SERVER_SESSION_ENTRY_KINDS = ["command", "output"] as const;
export type ServerSessionEntryKind =
	(typeof SERVER_SESSION_ENTRY_KINDS)[number];

export const SERVER_SESSION_LIMITS = {
	/** Characters of one entry; a longer one is cut and marked. */
	entryChars: 4000,
	/** Entries one append carries. */
	batch: 100,
	/** Entries one session keeps. */
	entries: 5000,
	list: 100,
} as const;

/** `POST .../sessions`: open a recorded session under an active `ssh_cert` or `root_session` grant. */
export const serverSessionOpenSchema = z.strictObject({
	grantId: z.uuid(),
});
export type ServerSessionOpen = z.infer<typeof serverSessionOpenSchema>;
export const SERVER_SESSION_OPEN_SHAPE =
	"{ grantId: the uuid of an active ssh_cert or root_session access grant of this project }";

/** `POST .../sessions/:session/entries`: what the machine's agent saw typed and answered. */
export const serverSessionAppendSchema = z.strictObject({
	entries: z
		.array(
			z.strictObject({
				kind: z.enum(SERVER_SESSION_ENTRY_KINDS),
				text: z.string().max(100_000),
				at: z.iso.datetime({ offset: true }).optional(),
			}),
		)
		.min(1)
		.max(SERVER_SESSION_LIMITS.batch),
});
export type ServerSessionAppend = z.infer<typeof serverSessionAppendSchema>;
export const SERVER_SESSION_APPEND_SHAPE = `{ entries: 1 to ${SERVER_SESSION_LIMITS.batch} of { kind: ${SERVER_SESSION_ENTRY_KINDS.join(" | ")}, text: what was typed or answered, at?: ISO time } }`;

export const serverSessionListQuerySchema = z.strictObject({
	server: z.string().trim().min(1).max(SERVER_LIMITS.name).optional(),
	state: z.enum(SERVER_SESSION_STATES).optional(),
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(SERVER_SESSION_LIMITS.list)
		.optional(),
});
export const SERVER_SESSION_LIST_SHAPE = `?server=<name>&state=${SERVER_SESSION_STATES.join("|")}&limit=1..${SERVER_SESSION_LIMITS.list}`;

export type ServerSessionEntryView = {
	seq: number;
	kind: ServerSessionEntryKind;
	/** Scrubbed of secrets before it was stored; a cut entry ends with a marker. */
	text: string;
	at: string;
};

export type ServerSessionView = {
	id: string;
	projectId: string;
	server: string;
	environment: ServerEnvironment;
	/** The access grant the session runs under, and what kind of access that is. */
	grantId: string;
	level: "shell" | "root";
	/** Who is in the session: the grantee of the grant. */
	actor: { id: string; name: string };
	state: ServerSessionState;
	entryCount: number;
	startedAt: string;
	endedAt: string | null;
	/** Why a cut session was cut. */
	endReason: string | null;
};
// ---- Lines the machine's agent runs inside a session: a kubectl argv or a docker exec (ISS-1847) ----

export const SERVER_SESSION_LINE_KINDS = ["kubectl", "exec"] as const;
export type ServerSessionLineKind = (typeof SERVER_SESSION_LINE_KINDS)[number];
export const SERVER_SESSION_LINE_STATES = [
	"pending",
	"running",
	"done",
	"failed",
	"cancelled",
] as const;
export type ServerSessionLineState =
	(typeof SERVER_SESSION_LINE_STATES)[number];

/** Which line each machine kind takes: a k8s machine a kubectl argv, a coolify or docker one a docker exec. */
export const SERVER_SESSION_LINE_KIND_OF: Record<
	ServerKind,
	ServerSessionLineKind | null
> = { k8s: "kubectl", coolify: "exec", docker: "exec", host: null };

const argvField = z.array(z.string().min(1).max(4000)).min(1).max(40);
/**
 * `POST .../session-lines`: one line an agent runs for an open session. The agent holds the guards
 * (the pod a workload owns, the declared services, the owner-approval acts); core holds the session,
 * its grant and the record.
 */
export const serverSessionLineOrderSchema = z.strictObject({
	sessionId: z.uuid(),
	line: z.discriminatedUnion("kind", [
		z.strictObject({
			kind: z.literal("kubectl"),
			argv: argvField,
			/** The machine's service the line is for, when it lists several (the agent refuses a line that names none). */
			service: z.string().trim().min(1).max(60).optional(),
		}),
		z.strictObject({
			kind: z.literal("exec"),
			service: z.string().trim().min(1).max(60).optional(),
			target: z.string().trim().min(1).max(200),
			command: argvField,
			index: z.number().int().min(0).max(50).optional(),
		}),
	]),
});
export type ServerSessionLineOrder = z.infer<
	typeof serverSessionLineOrderSchema
>;
export const SERVER_SESSION_LINE_ORDER_SHAPE =
	"{ sessionId: an open session's uuid, line: { kind: kubectl, argv: [kubectl words] } | { kind: exec, target: the application or container, command: [argv], index?: which container } }; a read-only line runs at once, an exec line that can write becomes an exec command waiting for approval, a kubectl line that can write is refused";

export const serverSessionLineReportSchema = z.strictObject({
	signature: z.string().regex(/^[0-9a-f]{64}$/),
	ok: z.boolean(),
	result: z.string().max(100_000),
});
export type ServerSessionLineReport = z.infer<
	typeof serverSessionLineReportSchema
>;
export const SERVER_SESSION_LINE_REPORT_SHAPE =
	"{ signature: the one claim returned, ok: whether the line ran, result: what it printed }";

export const serverSessionLineListQuerySchema = z.strictObject({
	state: z.enum(SERVER_SESSION_LINE_STATES).optional(),
	session: z.uuid().optional(),
});
export const SERVER_SESSION_LINE_LIST_SHAPE = `?state=${SERVER_SESSION_LINE_STATES.join("|")}&session=<session uuid>`;

export type ServerSessionLineView = {
	id: string;
	sessionId: string;
	server: string;
	environment: ServerEnvironment;
	kind: ServerSessionLineKind;
	state: ServerSessionLineState;
	/** The line as the history shows it, scrubbed of secrets. */
	text: string;
	/** `approved` on a root (owner-approved) session, else `immediate`; the agent's owner-approval guard reads it. */
	mode: "approved" | "immediate";
	createdAt: string;
	finishedAt: string | null;
};
export type ServerSessionLineListResponse = { lines: ServerSessionLineView[] };
export type ServerSessionLineResponse =
	| { line: ServerSessionLineView }
	| { command: ServerCommandView };
/** What the claim hands the agent: the raw line (the only place it is read from) under core's signature. */
export type ServerSessionLineClaimResponse = {
	line: ServerSessionLineView;
	order: ServerSessionLineOrder["line"];
	signature: string;
	machine: ServerMachineStanding;
};

export type ServerSessionResponse = { session: ServerSessionView };
export type ServerSessionListResponse = { sessions: ServerSessionView[] };
export type ServerSessionDetailResponse = {
	session: ServerSessionView;
	entries: ServerSessionEntryView[];
};

// ---- The Coolify door: a call passed only for the project's own applications ----

/**
 * `POST /api/projects/:id/servers/:server/coolify`: one call to the machine's Coolify API, passed
 * only when it names an application of this project (its Coolify deploy bindings' targets).
 * `path` is under /api/v1 (applications, deployments, deploy).
 */
export const serverCoolifyCallSchema = z.strictObject({
	method: z.enum(["GET", "POST"]),
	path: z.string().trim().min(1).max(300),
	query: z.record(z.string().min(1).max(60), z.string().max(300)).optional(),
});
export type ServerCoolifyCall = z.infer<typeof serverCoolifyCallSchema>;
export const SERVER_COOLIFY_CALL_SHAPE =
	"{ method: GET | POST, path: GET /applications | /applications/<uuid> | /applications/<uuid>/logs | /applications/<uuid>/envs (names only) | POST /applications/<uuid>/restart | GET /deployments/applications/<uuid> | POST /deploy?uuid=<uuid>[&force=true], query?: { lines?, skip?, take?, uuid?, force? } } (a restart or deploy runs on dev and stg; on prod it waits for approval through the command door)";
export type ServerCoolifyResponse = { status: number; body: unknown };

// ---- Parity with the tool Forge replaces (ISS-1847, REQ-126 BC-10) ----

/**
 * One target of the tool Forge replaces (forge-ops' `ops-mcp check`), as the move reads it: its name,
 * what it is, and the verbs it offers. No access block and no secret: names and flags only.
 */
export const serverParityTargetSchema = z.strictObject({
	name: nameField,
	kind: z.enum(["k8s", "docker"]),
	commands: z.strictObject({
		shell: z.boolean().optional(),
		restart: z.boolean().optional(),
		env: z.boolean().optional(),
		/**
		 * `versioned` is a deploy that takes an image tag (registry grammar, not `latest`). `script` is a deploy
		 * a host script runs (its steps are no compose pull and up), `script_versioned` one that takes a version.
		 */
		deploy: z
			.enum(["no", "yes", "versioned", "script", "script_versioned"])
			.optional(),
		/** The names of the target's named read commands (`migrate-status`, `app-env`): names only, never the argv. */
		named: z.array(nameField).max(50).optional(),
	}),
});
export type ServerParityTarget = z.infer<typeof serverParityTargetSchema>;

/** `POST /api/projects/:id/servers/parity`: read-only, writes nothing. */
export const serverParityRequestSchema = z.strictObject({
	targets: z.array(serverParityTargetSchema).min(1).max(100),
});
export type ServerParityRequest = z.infer<typeof serverParityRequestSchema>;
export const SERVER_PARITY_SHAPE = `{ targets: 1 to 100 of { name: the target's name, kind: k8s | docker, commands: { shell?, restart?, env?: boolean, deploy?: no | yes | versioned | script | script_versioned, named?: up to 50 names of its named read commands } } }`;

export type ServerParityCover = {
	machine: string;
	service: string;
	project: string;
	kind: ServerKind;
	environment: ServerEnvironment;
};
export type ServerParityRow = {
	target: string;
	/** The services that carry this target: its own name, and `<name>-frontend`. */
	covered: ServerParityCover[];
	/** What is missing for the target to run through Forge, by name; empty when it is fully carried. */
	gaps: string[];
};
export type ServerParityResponse = {
	/** True when every target is carried with no gap: the tool it replaces can be switched off for them. */
	complete: boolean;
	targets: ServerParityRow[];
};


export const SERVER_DECLARED_READ_LIMITS = {
	reads: 30,
	outputChars: SERVER_COMMAND_LIMITS.resultChars,
} as const;

export const SERVER_DECLARED_READ_NAME = /^[a-z][a-z0-9-]{0,39}$/;

export const serverDeclaredReadSchema = z.strictObject({
	name: z.string().regex(SERVER_DECLARED_READ_NAME),
	server: nameField,
	service: nameField,
	summary: z.string().trim().min(3).max(200),
	command: z.array(z.string().min(1).max(500)).min(1).max(40),
	target: z.string().trim().min(1).max(200).optional(),
	container: nameField.optional(),
});
export type ServerDeclaredRead = z.infer<typeof serverDeclaredReadSchema>;

export const SERVER_DECLARED_READ_APPROVALS = [
	"none",
	"needed",
	"waiting",
	"approved",
] as const;
export type ServerDeclaredReadApproval =
	(typeof SERVER_DECLARED_READ_APPROVALS)[number];
export type ServerDeclaredReadView = {
	name: string;
	server: string;
	service: string;
	summary: string;
	approval: ServerDeclaredReadApproval;
};
export type ServerDeclaredReadListResponse = {
	reads: ServerDeclaredReadView[];
	howToDeclare: string | null;
};

export const serverDeclaredReadRunSchema = z.strictObject({});
export const SERVER_DECLARED_READ_RUN_SHAPE =
	"{} (the read is the project's declared one, run as declared; it takes no argument)";

export type ServerDeclaredReadRunResponse = {
	read: string;
	commandId: string;
	server: string;
	service: string;
	state: ServerCommandState;
	exitCode: number | null;
	output: string | null;
	outputLimit: number;
	cut: string | null;
	finishedAt: string | null;
};

export type ServerDeclaredReadApprovalResponse = {
	read: string;
	commandId: string;
	state: ServerCommandState;
	approvers: string[];
};
