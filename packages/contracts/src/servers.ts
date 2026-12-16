// A project's servers as a Forge object (ISS-1847, REQ-126): the catalogue of the machines a project
// owns, what each kind lets a master do on it and whether that needs an approval, and the refusals
// that keep a command on the project's own declared machines. The catalogue holds no secret: a key
// lives on the infra agent's host, never in a row, a view or a master's output (BC-8).

import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";

/** What a machine runs: a docker host, a Kubernetes cluster, a Coolify instance, or a plain host. */
export const SERVER_KINDS = ["docker", "k8s", "coolify", "host"] as const;
export type ServerKind = (typeof SERVER_KINDS)[number];

/** `prod` is the one environment a write waits for the approval permission holder on (BC-6). */
export const SERVER_ENVIRONMENTS = ["dev", "stg", "prod"] as const;
export type ServerEnvironment = (typeof SERVER_ENVIRONMENTS)[number];

export const SERVER_LIMITS = { name: 60, role: 60 } as const;

/** The lower-case name a command addresses a machine by, unique inside its project. */
export const SERVER_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** The actions a master can run on a machine; a read runs at once, a write is logged. */
export const SERVER_READ_ACTIONS = [
	"status",
	"logs",
	"events",
	"metrics",
] as const;
export const SERVER_WRITE_ACTIONS = [
	"set_env",
	"set_command",
	"restart",
	"deploy",
	"backup_db",
	"rollback",
] as const;
export type ServerReadAction = (typeof SERVER_READ_ACTIONS)[number];
export type ServerWriteAction = (typeof SERVER_WRITE_ACTIONS)[number];
export type ServerAction = ServerReadAction | ServerWriteAction;

/**
 * The two history rows a scoped access grant leaves (BC-27, BC-28): one when a credential is
 * issued, one when it is revoked. They are not orderable commands: the command door refuses them.
 */
export const SERVER_ACCESS_ACTIONS = ["grant_access", "revoke_access"] as const;
export type ServerAccessAction = (typeof SERVER_ACCESS_ACTIONS)[number];

/** Which kinds each write action applies to; every kind takes every read. */
const WRITE_ACTION_KINDS: Record<ServerWriteAction, readonly ServerKind[]> = {
	set_env: ["docker", "k8s", "coolify"],
	set_command: ["docker", "k8s", "coolify"],
	restart: ["docker", "k8s", "coolify", "host"],
	deploy: ["docker", "k8s", "coolify"],
	backup_db: ["docker", "k8s", "host"],
	rollback: ["docker", "k8s", "coolify"],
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
): ServerActionEntry[] {
	return [
		...SERVER_READ_ACTIONS.map((action) => ({
			action,
			writes: false,
			needsApproval: false,
		})),
		...SERVER_WRITE_ACTIONS.filter((a) =>
			WRITE_ACTION_KINDS[a].includes(kind),
		).map((action) => ({
			action,
			writes: true,
			needsApproval: environment === "prod",
		})),
	];
}

export const SERVER_REFUSAL_CODES = [
	"SERVER_PROJECT_UNDECLARED",
	"SERVER_OF_OTHER_PROJECT",
	"SERVER_UNKNOWN",
	"SERVER_NAME_TAKEN",
	"SERVER_HOLDER_NOT_MEMBER",
	"SERVER_UPDATE_EMPTY",
	"SERVER_ACTION_UNSUPPORTED",
	"SERVER_COMMAND_PARAM_SECRET",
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
	"SERVER_ACCESS_EXPIRY_INVALID",
	"SERVER_ACCESS_UNKNOWN",
	"SERVER_ACCESS_NOT_WAITING",
	"SERVER_ACCESS_NOT_READY",
	"SERVER_ACCESS_NOT_ISSUING",
	"SERVER_ACCESS_SELF_APPROVAL",
	"SERVER_ACCESS_SIGNATURE_MISMATCH",
	"SERVER_ACCESS_REPORT_SECRET",
	"SERVER_ACCESS_NOT_DROPPABLE",
	"SERVER_ACCESS_CERT_NOT_REVOCABLE",
	"SERVER_ACCESS_REPORT_INVALID",
	"SERVER_SHELL_NOT_HELD",
	"SERVER_SERVICE_UNKNOWN",
	"SERVER_SERVICE_OF_OTHER_PROJECT",
	"SERVER_SERVICE_REQUIRED",
	"SERVER_SERVICE_NAME_TAKEN",
	"SERVER_SERVICE_PROJECT_UNKNOWN",
] as const;
export type ServerRefusalCode = (typeof SERVER_REFUSAL_CODES)[number];

export const SERVER_REFUSAL_STATUSES = {
	SERVER_UNKNOWN: 404,
	SERVER_OF_OTHER_PROJECT: 403,
	SERVER_NAME_TAKEN: 409,
	SERVER_COMMAND_UNKNOWN: 404,
	SERVER_COMMAND_NOT_WAITING: 409,
	SERVER_COMMAND_NOT_READY: 409,
	SERVER_COMMAND_NOT_RUNNING: 409,
	SERVER_COMMAND_SIGNATURE_MISMATCH: 403,
	SERVER_COMMAND_GRANT_ENDED: 409,
	SERVER_COMMAND_SELF_APPROVAL: 403,
	SERVER_AUTO_CELL_DENIED: 403,
	SERVER_AUTO_GRANT_UNKNOWN: 404,
	SERVER_ACCESS_SCOPE_DENIED: 403,
	SERVER_ACCESS_UNKNOWN: 404,
	SERVER_ACCESS_NOT_WAITING: 409,
	SERVER_ACCESS_NOT_READY: 409,
	SERVER_ACCESS_NOT_ISSUING: 409,
	SERVER_ACCESS_NOT_DROPPABLE: 409,
	SERVER_ACCESS_CERT_NOT_REVOCABLE: 409,
	SERVER_SHELL_NOT_HELD: 403,
	SERVER_ACCESS_SELF_APPROVAL: 403,
	SERVER_ACCESS_SIGNATURE_MISMATCH: 403,
	SERVER_SERVICE_UNKNOWN: 404,
	SERVER_SERVICE_OF_OTHER_PROJECT: 403,
	SERVER_SERVICE_NAME_TAKEN: 409,
	SERVER_SERVICE_PROJECT_UNKNOWN: 404,
} as const satisfies RefusalStatuses<ServerRefusalCode>;

const nameField = z
	.string()
	.trim()
	.min(1)
	.max(SERVER_LIMITS.name)
	.regex(SERVER_NAME_PATTERN);
const roleField = z.string().trim().min(1).max(SERVER_LIMITS.role);

/** `POST /api/projects/:id/servers`: declare a machine of this project. */
export const serverCreateRequestSchema = z.strictObject({
	name: nameField,
	role: roleField,
	kind: z.enum(SERVER_KINDS),
	environment: z.enum(SERVER_ENVIRONMENTS),
	holderId: z.uuid().nullable().optional(),
});
export type ServerCreateRequest = z.infer<typeof serverCreateRequestSchema>;
export const SERVER_CREATE_SHAPE = `{ name: lower-case letters, digits and dashes (1 to ${SERVER_LIMITS.name}), role: what it runs, kind: ${SERVER_KINDS.join(" | ")}, environment: ${SERVER_ENVIRONMENTS.join(" | ")}, holderId?: a project member's user uuid }`;

/** `PATCH /api/projects/:id/servers/:server`: the fields it changes, at least one. */
export const serverUpdateRequestSchema = z.strictObject({
	role: roleField.optional(),
	kind: z.enum(SERVER_KINDS).optional(),
	environment: z.enum(SERVER_ENVIRONMENTS).optional(),
	holderId: z.uuid().nullable().optional(),
});
export type ServerUpdateRequest = z.infer<typeof serverUpdateRequestSchema>;
export const SERVER_UPDATE_SHAPE =
	"{ role?, kind?, environment?, holderId?: user uuid or null } with at least one field";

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
};

/** `POST /api/projects/:id/servers/:server/services`: `:id` is the machine's responsible project; `projectId` owns the service. */
export const serverServiceCreateSchema = z.strictObject({
	name: nameField,
	projectId: z.uuid(),
});
export type ServerServiceCreateRequest = z.infer<
	typeof serverServiceCreateSchema
>;
export const SERVER_SERVICE_CREATE_SHAPE = `{ name: the service's lower-case name on this machine, projectId: the project that owns it }`;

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
	environment: ServerEnvironment;
	holder: { id: string; name: string } | null;
	/** What a master may run on it, and which of that waits for an approval. */
	actions: ServerActionEntry[];
	createdAt: string;
	updatedAt: string;
};

/** A machine's few figures as percent used, read from the responsible project's monitoring connection; a figure is null where the server has no series for it. */
export type ServerMetrics = {
	cpu: number | null;
	memory: number | null;
	disk: number | null;
};
/** `metrics` is null where the responsible project binds no monitoring connection. */
export type ServerMetricsResponse = { metrics: ServerMetrics | null };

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
	note: 500,
	list: 200,
} as const;

/** A parameter named like a secret is refused: a command carries names and values to change, never a credential (BC-8). */
export const SERVER_PARAM_SECRET_PATTERN =
	/secret|passw|token|credential|private[_-]?key|api[_-]?key|auth/i;

export const SERVER_AUTO_LIMITS = { maxDays: 90 } as const;

const jsonObject = z.record(z.string().min(1).max(120), z.unknown());

/** `POST /api/projects/:id/servers/commands`: order a named command on one of the project's machines. */
export const serverCommandRequestSchema = z.strictObject({
	server: z.string().trim().min(1).max(SERVER_LIMITS.name),
	service: nameField.optional(),
	action: z.enum([...SERVER_READ_ACTIONS, ...SERVER_WRITE_ACTIONS]),
	params: jsonObject.optional(),
});
export type ServerCommandRequest = z.infer<typeof serverCommandRequestSchema>;
export const SERVER_COMMAND_SHAPE = `{ server: the machine's name, service?: this project's service on it (needed when it has several there), action: ${[...SERVER_READ_ACTIONS, ...SERVER_WRITE_ACTIONS].join(" | ")}, params?: an object of names and values to change, no credential }`;

/** `POST .../commands/:command/approve` and `/reject`. */
export const serverCommandDecisionSchema = z.strictObject({
	note: z.string().trim().min(1).max(SERVER_COMMAND_LIMITS.note).optional(),
});
export type ServerCommandDecision = z.infer<typeof serverCommandDecisionSchema>;
export const SERVER_COMMAND_DECISION_SHAPE =
	"{ note?: why, up to 500 characters }";

/** `POST .../commands/:command/report`: what the infra agent saw and did, with the signature it claimed the command under. */
export const serverCommandReportSchema = z.strictObject({
	signature: z.string().regex(/^[0-9a-f]{64}$/),
	ok: z.boolean(),
	before: jsonObject.nullable().optional(),
	after: jsonObject.nullable().optional(),
	result: z.string().trim().min(1).max(SERVER_COMMAND_LIMITS.resultChars),
});
export type ServerCommandReport = z.infer<typeof serverCommandReportSchema>;
export const SERVER_COMMAND_REPORT_SHAPE =
	"{ signature: the 64 hex characters the claim returned, ok: boolean, before?: object, after?: object, result: what happened, up to 4000 characters }";

export type ServerCommandView = {
	id: string;
	projectId: string;
	server: string;
	/** The service the command was ordered for; null for a command that predates services or a machine-level one. */
	service: string | null;
	environment: ServerEnvironment;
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
	createdAt: string;
	decidedAt: string | null;
	finishedAt: string | null;
};
export type ServerCommandListResponse = { commands: ServerCommandView[] };
export type ServerCommandResponse = { command: ServerCommandView };
/** What a claim hands the infra agent: the command and the signature core made over it. */
export type ServerCommandClaimResponse = {
	command: ServerCommandView;
	signature: string;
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
});
export const SERVER_COMMAND_LIST_SHAPE = `?server=<name>&state=${SERVER_COMMAND_STATES.join("|")}&limit=1..${SERVER_COMMAND_LIMITS.list}`;

// ---- Auto grants: a prod write that skips the per-command approval, for one agent and a while ----

/**
 * `POST /api/projects/:id/servers/auto-grants`: the cell (environment x action) switches from
 * Waiting-approval to Auto for one grantee until `expiresAt`. `server`, when given, names the machine
 * the cell is asked for, and a machine that is not the project's own is a Deny cell that never
 * becomes Auto (BC-26).
 */
export const serverAutoGrantRequestSchema = z.strictObject({
	environment: z.enum(SERVER_ENVIRONMENTS),
	action: z.enum(SERVER_WRITE_ACTIONS),
	granteeId: z.uuid(),
	expiresAt: z.iso.datetime({ offset: true }),
	server: z.string().trim().min(1).max(SERVER_LIMITS.name).optional(),
});
export type ServerAutoGrantRequest = z.infer<
	typeof serverAutoGrantRequestSchema
>;
export const SERVER_AUTO_GRANT_SHAPE = `{ environment: prod, action: ${SERVER_WRITE_ACTIONS.join(" | ")}, granteeId: a project member's user uuid, expiresAt: an ISO time within ${SERVER_AUTO_LIMITS.maxDays} days, server?: the machine's name }`;

export type ServerAutoGrantView = {
	id: string;
	projectId: string;
	environment: ServerEnvironment;
	action: ServerWriteAction;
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
});
export const SERVER_AUTO_GRANT_LIST_SHAPE =
	"?all=true to include expired and revoked grants";

// ---- Scoped access grants: a credential for one database or named apps, minted on the host ----

/**
 * What a scoped grant lets its grantee do. `db_readonly` is a read-only account on one database of a
 * machine; `app_token` is a token that deploys and reads the logs of the apps it names, nothing else.
 * Core keeps the kind, the scope and an opaque handle of the credential; the value is minted by the
 * infra agent on its host and handed to the grantee there, so core never holds, logs or prints it.
 * `ssh_cert` (BC-18) is a certificate for a public key the person passes, signed by the CA key the
 * infra agent holds on its host, valid one hour for one login; a certificate is public, so the agent
 * reports it whole and the grantee reads it from Forge.
 */
export const SERVER_ACCESS_KINDS = [
	"db_readonly",
	"app_token",
	"ssh_cert",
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
};

export const SERVER_ACCESS_LIMITS = {
	maxDays: 30,
	apps: 10,
	database: 63,
	/** How long an SSH certificate lasts, from the request. */
	sshCertMinutes: 60,
	sshPublicKey: 1200,
	sshPrincipal: 32,
	certificate: 6000,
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
	kind: z.enum(SERVER_ACCESS_KINDS),
	scope: z.record(z.string().min(1).max(60), z.unknown()),
	/** Required for every kind but `ssh_cert`, whose certificate always lasts the hour from the request. */
	expiresAt: z.iso.datetime({ offset: true }).optional(),
});
export type ServerAccessRequest = z.infer<typeof serverAccessRequestSchema>;
export const SERVER_ACCESS_REQUEST_SHAPE = `{ server: the machine's name, kind: ${SERVER_ACCESS_KINDS.join(" | ")}, scope: db_readonly { database: one database's name } | app_token { apps: 1 to ${SERVER_ACCESS_LIMITS.apps} application names, operations?: ${SERVER_APP_OPERATIONS.join(" and/or ")} }, expiresAt: an ISO time within ${SERVER_ACCESS_LIMITS.maxDays} days (not taken for ssh_cert, whose scope is { publicKey: one OpenSSH public key line, principal: the login on the machine } and which lasts ${SERVER_ACCESS_LIMITS.sshCertMinutes} minutes) }`;

/** What the infra agent reports after minting: an opaque handle and where the grantee reads it, never the credential. */
export const SERVER_ACCESS_HANDLE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/;
export const SERVER_ACCESS_PATH_PATTERN = /^\/[A-Za-z0-9._/-]{1,199}$/;
export const serverAccessReportSchema = z.strictObject({
	signature: z.string().regex(/^[0-9a-f]{64}$/),
	ok: z.boolean(),
	handle: z.string().regex(SERVER_ACCESS_HANDLE_PATTERN).optional(),
	handoffPath: z.string().regex(SERVER_ACCESS_PATH_PATTERN).optional(),
	/** An `ssh_cert`'s certificate, one OpenSSH line; public, so it is carried whole. */
	certificate: z.string().trim().min(1).max(SERVER_ACCESS_LIMITS.certificate).optional(),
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
});
export const SERVER_ACCESS_LIST_SHAPE = `?state=${SERVER_ACCESS_STATES.join("|")}&drop=pending`;
