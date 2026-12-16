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
] as const;
export type ServerRefusalCode = (typeof SERVER_REFUSAL_CODES)[number];

export const SERVER_REFUSAL_STATUSES = {
	SERVER_UNKNOWN: 404,
	SERVER_OF_OTHER_PROJECT: 403,
	SERVER_NAME_TAKEN: 409,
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
});
export type ServerResolveRequest = z.infer<typeof serverResolveRequestSchema>;
export const SERVER_RESOLVE_SHAPE = "{ server: the machine's name }";

export type ServerView = {
	id: string;
	projectId: string;
	projectSlug: string;
	name: string;
	role: string;
	kind: ServerKind;
	environment: ServerEnvironment;
	holder: { id: string; name: string } | null;
	/** What a master may run on it, and which of that waits for an approval. */
	actions: ServerActionEntry[];
	/** Grafana readings; null until the project's monitoring connection reports them. */
	metrics: null;
	createdAt: string;
	updatedAt: string;
};

export type ServerListResponse = { servers: ServerView[] };
export type ServerResolveResponse = { server: ServerView };
