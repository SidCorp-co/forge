// One permission vocabulary (pattern v2 BC-20, ADR 0007): every check in core asks
// `can(actor, permission, resource)` for a `<resource>.<verb>` named here, and nothing else decides
// who may act. A role is a permission set declared below as data; a membership may carry a grant of
// further permissions on its project; a token narrows what its holder reaches.

/** Every resource an approve-type act decides, each with its own `<resource>.approve`. */
const APPROVAL_RESOURCES = [
	"requirements",
	"mockups",
	"suggestions",
	"workflow-designs",
	"contracts",
	"feedback",
	"releases",
	"plans",
	"patterns",
	"previews",
	"servers",
] as const;
export type ApprovalResource = (typeof APPROVAL_RESOURCES)[number];
export type ApprovalPermission = `${ApprovalResource}.approve`;

export const approvalPermission = (
	resource: ApprovalResource,
): ApprovalPermission => `${resource}.approve`;

const APPROVE = APPROVAL_RESOURCES.map(approvalPermission);

/** Read every row of a project. */
const READ = ["project.read"] as const;

/**
 * Read a project's servers and their history (ISS-1847): a viewer's, and the one read a support
 * room's account holds on its room's project, so the room's agent sees the project's live state.
 */
const SERVERS_READ = ["servers.read"] as const;

/**
 * Order, claim and report infrastructure commands (ISS-1847): a member's, and a support room's
 * account on its room's project. An order runs at once unless the project's own tier policy holds
 * it (ISS-2418), where it waits for a holder of `servers.approve` or their word in a room.
 */
const SERVERS_COMMAND = ["servers.command"] as const;

/**
 * Ask Forge for a short-lived SSH certificate to a project's own machine (ISS-1847, REQ-126 BC-18).
 * Admin's by default, like a deploy: a member or an agent's membership holds it only where the
 * project's grant names it. The certificate lasts one hour; no approval waits behind it.
 */
const SERVERS_SHELL = ["servers.shell"] as const;

/**
 * Write a project's rows. The resource-named writes are acts that once read the actor's agency; they
 * are plain writes now, held by whoever holds the role.
 */
const WRITE = [
	"project.write",
	"workflow-designs.write",
	"workflow-observations.write",
	"questionnaires.write",
	"onboarding.write",
	"ecosystem-links.write",
	"contracts.write",
	"suggestions.write",
	"shares.write",
] as const;

/**
 * Open, act on and close a Forge Box on the project (ISS-1394): a member's, and the one grant a
 * support room's agent account holds, on its room's own project alone, so its look can drive a
 * screen and write nothing else. The box doors still declare `project.write`; only the look reaches
 * a box with this alone.
 */
const BOXES = ["boxes.drive"] as const;

/**
 * Acts that once refused an agent. They are permissions a member holds, and a named token grant
 * holds only where it names them (`TOKEN_EXPLICIT_PERMISSIONS`).
 */
const PERSONAL = [
	"questionnaires.answer",
	"onboarding.request",
	"charter.write",
	"commitments.write",
] as const;

/**
 * Configure the project, manage its members, admit an issue straight to `open` (`issues.admit`), and
 * the admin acts that once refused an agent.
 */
const ADMIN = [
	"project.admin",
	"members.admin",
	"issues.admit",
	"feedback.redact",
	"comments.moderate",
] as const;

/**
 * Dispatch, cancel or roll back a deploy. Admin's by default; a member or an agent's membership holds
 * it only where the project's grant names it.
 */
const DEPLOY = ["deploys.run"] as const;

/**
 * Open a frozen answer to anyone holding its link, outside the project. Admin's by default; a member
 * holds it only where the project's grant names it, and a named token grant only where it names it.
 */
const PUBLIC_SHARE = ["shares.public"] as const;

/**
 * Have the assistant run a short computation over the project's data in an isolated sandbox
 * (REQ-32 C1). Admin's by default; a member holds it only where the project's grant names it, and a
 * named token grant only where it names it, so an external chat door's credential, whose grant names
 * route groups alone, never does.
 */
const EXEC = ["assistant.exec"] as const;

/**
 * Add, edit, delete and reveal a project's environment variables, and decide an agent's proposed
 * change to one (REQ-80 BC-1, BC-2, BC-6). Admin's by default; a member holds it only where the
 * project's grant names it, and a named token grant only where it names it.
 */
const ENV = ["env.manage"] as const;

/**
 * Lower a gate profile Forge raised after a failed deploy (REQ-76 BC-13; REQ-12 BC-20,
 * ISS-823): a permission, never the writer's kind. Admin's by default; a member holds it only where
 * the project's grant names it, and a named token grant only where it names it.
 */
const GATES = ["gates.lower"] as const;

export const PROJECT_PERMISSIONS = [
	...READ,
	...SERVERS_READ,
	...SERVERS_COMMAND,
	...SERVERS_SHELL,
	...WRITE,
	...BOXES,
	...PERSONAL,
	...APPROVE,
	...DEPLOY,
	...PUBLIC_SHARE,
	...EXEC,
	...ENV,
	...GATES,
	...ADMIN,
] as const;
export type ProjectPermission = (typeof PROJECT_PERMISSIONS)[number];

/** An organization's own acts; an org owner or admin also holds project `admin` on every project of the org. */
export const ORG_PERMISSIONS = ["org.read", "org.admin", "org.own"] as const;
export type OrgPermission = (typeof ORG_PERMISSIONS)[number];

export const PERMISSIONS = [
	...PROJECT_PERMISSIONS,
	...ORG_PERMISSIONS,
] as const;
export type Permission = (typeof PERMISSIONS)[number];
/** Whether a person or an agent is at the keyboard of an act: what an actor carries and an audit row records. */
export type ActorAgency = "human" | "agent";

/** The project roles, weakest first. */
export const PROJECT_ROLES = ["viewer", "member", "admin"] as const;
type ProjectRole = (typeof PROJECT_ROLES)[number];

/**
 * What each project role holds. Approval is admin's by default; to let members approve, add
 * `...APPROVE` to the member line.
 */
export const ROLE_PERMISSIONS: Readonly<
	Record<ProjectRole, readonly ProjectPermission[]>
> = {
	viewer: [...READ, ...SERVERS_READ],
	member: [
		...READ,
		...SERVERS_READ,
		...SERVERS_COMMAND,
		...WRITE,
		...BOXES,
		...PERSONAL,
	],
	admin: [
		...READ,
		...SERVERS_READ,
		...SERVERS_COMMAND,
		...SERVERS_SHELL,
		...WRITE,
		...BOXES,
		...PERSONAL,
		...APPROVE,
		...DEPLOY,
		...PUBLIC_SHARE,
		...EXEC,
		...ENV,
		...GATES,
		...ADMIN,
	],
};

/**
 * Who a person reads as holding each permission: the project role that holds it by default
 * (`ROLE_PERMISSIONS`), or, for an approve act a grant may hand a member, the approver it makes.
 * A standing that waits on a permission's holder names this, never the id (ISS-605); a permission
 * added above without a label here does not typecheck.
 */
export const PERMISSION_ROLE_LABELS: Readonly<Record<Permission, string>> = {
	"project.read": "Viewer",
	"servers.read": "Viewer",
	"servers.command": "Member",
	"servers.shell": "Admin",
	"project.write": "Member",
	"workflow-designs.write": "Member",
	"workflow-observations.write": "Member",
	"questionnaires.write": "Member",
	"onboarding.write": "Member",
	"ecosystem-links.write": "Member",
	"contracts.write": "Member",
	"suggestions.write": "Member",
	"shares.write": "Member",
	"boxes.drive": "Member",
	"questionnaires.answer": "Member",
	"onboarding.request": "Member",
	"charter.write": "Member",
	"commitments.write": "Member",
	"requirements.approve": "Requirement approver",
	"mockups.approve": "Mockup approver",
	"suggestions.approve": "Suggestion approver",
	"workflow-designs.approve": "Design approver",
	"contracts.approve": "Contract approver",
	"feedback.approve": "Feedback triager",
	"releases.approve": "Release approver",
	"plans.approve": "Plan approver",
	"patterns.approve": "Pattern reviewer",
	"previews.approve": "Preview approver",
	"servers.approve": "Server approver",
	"deploys.run": "Deployer",
	"shares.public": "Admin",
	"assistant.exec": "Admin",
	"env.manage": "Admin",
	"gates.lower": "Admin",
	"project.admin": "Admin",
	"members.admin": "Admin",
	"issues.admit": "Admin",
	"feedback.redact": "Admin",
	"comments.moderate": "Admin",
	"org.read": "Org member",
	"org.admin": "Org admin",
	"org.own": "Org owner",
};

const ORG_ROLES = ["member", "admin", "owner"] as const;
type OrgRole = (typeof ORG_ROLES)[number];

export const ORG_ROLE_PERMISSIONS: Readonly<
	Record<OrgRole, readonly OrgPermission[]>
> = {
	member: ["org.read"],
	admin: ["org.read", "org.admin"],
	owner: ["org.read", "org.admin", "org.own"],
};

/**
 * Permissions a named token grant holds only where it names them: its route groups do not reach
 * them. A full grant (`*`) holds them as it holds everything else its holder's role and membership
 * grant hold, and a session holds them by its role (the owner's ruling of 2026-10-08, ADR 0007
 * amendment). Every approve permission is one: a named token approves only where it names the
 * approval.
 */
export const TOKEN_EXPLICIT_PERMISSIONS: readonly Permission[] = [
	"workflow-observations.write",
	"questionnaires.answer",
	"onboarding.request",
	"charter.write",
	"commitments.write",
	"feedback.redact",
	"comments.moderate",
	"shares.public",
	"assistant.exec",
	"env.manage",
	"gates.lower",
	"servers.shell",
	...APPROVE,
];

/**
 * Permissions a token whose grant names the key never holds, whatever its holder's role: an observer
 * credential reads the code into an observation and cannot write or decide the design it is read
 * against (REQ-17 BC-20, design-reconciliation `dispatch-observer`).
 */
export const TOKEN_GRANT_EXCLUSIONS: Readonly<
	Partial<Record<Permission, readonly Permission[]>>
> = {
	"workflow-observations.write": [
		"workflow-designs.write",
		"workflow-designs.approve",
	],
};

/** The verb of a permission: anything but `read` is a write, and needs a token's `write` scope. */
export const permissionVerb = (permission: Permission): string =>
	permission.slice(permission.lastIndexOf(".") + 1);

export const PERMISSION_REFUSAL_CODES = ["PERMISSION_FORBIDDEN"] as const;
export type PermissionRefusalCode = (typeof PERMISSION_REFUSAL_CODES)[number];

export type PermissionScope =
	| { kind: "project"; id: string }
	| { kind: "org"; id: string };

/**
 * What a project permission is asked about: a resource of a project. Only `projectId` decides today;
 * `type` and `id` name the row so that per-resource permissions need no call site to change.
 */
export interface ProjectResource {
	type: string;
	id: string | null;
	projectId: string;
}

/** What an org permission is asked about. */
export interface OrgResource {
	type: "org";
	id: string;
}

/** The one refusal for a missing permission; `permission` and `scope` ride beside the envelope's fields. */
export interface PermissionRefusal {
	code: PermissionRefusalCode;
	path: string;
	detail: string;
	permission: Permission;
	scope: PermissionScope;
}
