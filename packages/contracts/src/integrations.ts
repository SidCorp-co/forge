import type {
	AgentPathKind,
	IntegrationProvider,
	schema,
} from "@forge/core/public";
import type { RefusalStatuses } from "./refusal.js";
/** Re-exported, never re-declared — `INTEGRATION_PROVIDERS` in core is the list. */
import type { Said } from "./said.js";

export type {
	AgentPathKind,
	IntegrationCapabilities,
	IntegrationProvider,
} from "@forge/core/public";

/**
 * ISS-1071 — whether an agent working a project may use one of its integrations. Two values and
 * no more: this is a binary grant, and per-tool scoping within a provider is a different question
 * that this deliberately cannot express.
 */
export const AGENT_ACCESS_VALUES = ["none", "all"] as const;
export type AgentAccess = (typeof AGENT_ACCESS_VALUES)[number];

/** `'user' | 'org' | 'instance'` — the connection owner namespace. */
export type IntegrationOwnerType = schema.IntegrationOwnerType;
/** `'deploy' | 'service' | 'source'` — what a binding is FOR. */
export type BindingRole = schema.BindingRole;
/** `'outbound' | 'inbound'` — delivery direction. */
export type IntegrationDeliveryDirection = schema.IntegrationDeliveryDirection;
/** `'pending' | 'ok' | 'failed'` — delivery status. */
export type IntegrationDeliveryStatus = schema.IntegrationDeliveryStatus;

/**
 * Owner-facing connection summary — the credential, owned by a principal.
 * Projection of `summarizeConnection`; never echoes the encrypted secret bytes.
 */
/** A connection's health bucketed for display, computed by core (`integrations/route-helpers.ts:connectionHealthStatus`). */
export type ConnectionDirectoryStatus =
	| "connected"
	| "degraded"
	| "error"
	| "not_connected"
	| "needs_reauth"
	| "needs_scope"
	| "disabled"
	| "unverified";

export interface ConnectionSummary {
	id: string;
	ownerType: IntegrationOwnerType;
	ownerId: string;
	provider: IntegrationProvider;
	displayName: string | null;
	/** Connection-scoped non-secret config (e.g. coolify baseUrl). */
	config: Record<string, unknown>;
	active: boolean;
	lastHealthStatus: string | null;
	/** The sentence behind a non-ok status, where the adapter recorded one (never secret bytes). */
	lastHealthDetail?: string | null;
	/** `lastHealthDetail` as said; null on a row recorded before it was kept. */
	lastHealthSays?: Said | null;
	lastHealthAt: string | null;
	breakerOpenedAt: string | null;
	/** The health above, bucketed by core's one rule; readers show this rather than re-deriving it. */
	directoryStatus: ConnectionDirectoryStatus;
	/** True when an encrypted credential is stored — the bytes are never returned. */
	hasSecrets: boolean;
	createdAt: string;
	updatedAt: string;
}

/**
 * Project-facing integration summary, projected from a binding + its owning
 * connection. `id` is the BINDING id (== old project_integration id for
 * backfilled rows); health/breaker + secret-presence come from the connection;
 * `config` is the effective overlay (connection.config + binding overrides).
 */
export interface BindingSummary {
	id: string;
	connectionId: string;
	projectId: string;
	provider: IntegrationProvider;
	role: BindingRole;
	config: Record<string, unknown>;
	/** Raw binding-tier overrides (e.g. coolify resourceUuid/branch) — `config`
	 *  is the merged connection+binding view; this distinguishes a per-project
	 *  value from one inherited off the shared connection. */
	bindingConfig: Record<string, unknown>;
	/** ISS-558 — binding label. Empty string = default/unlabeled; non-empty = a named
	 *  extra binding of a provider declaring `multiBinding` (a second storefront, say). */
	label: string;
	/** Both tiers must be on for the integration to resolve. Kept as the AND so
	 *  every existing reader ("is this live?") is unchanged; the two flags below
	 *  say WHICH tier is off, which a single collapsed boolean cannot. */
	active: boolean;
	/** Project tier — does THIS project opt in. Written by the binding document's
	 *  `active` (and switched off by DELETE), which a project admin may do. */
	bindingActive: boolean;
	/** Credential tier — is the org-shared connection enabled at all. False here
	 *  means no project can use it, and only an org owner/admin can flip it (via
	 *  the connection route, not a binding PATCH). */
	connectionActive: boolean;
	lastHealthStatus: string | null;
	lastHealthDetail?: string | null;
	/** `lastHealthDetail` as said; null on a row recorded before it was kept. */
	lastHealthSays?: Said | null;
	lastHealthAt: string | null;
	breakerOpenedAt: string | null;
	/** True when the connection stores an encrypted credential. */
	hasSecrets: boolean;
	/** True when the binding carries an inbound-webhook HMAC secret. */
	integrationSecretSet: boolean;
	agentAccess: AgentAccess;
	/**
	 * The declared risk class of this provider's agent path, so a screen can say what the grant
	 * means without knowing the provider: `none` renders no control at all, `core-mediated` means
	 * Forge stays in the call path, `direct-mcp` means the credential is handed to the runner box.
	 */
	agentPathKind: AgentPathKind;
	/** The binding row's revision: what `DELETE /api/projects/:id/bindings/:bindingId` is sent as
	 *  `baseRevision`, so a binding is disconnected whether or not it has a binding-v1 document. */
	revision: number;
	createdAt: string;
	updatedAt: string;
}

export type IntegrationCardStatus =
	| "connected"
	| "attention"
	| "error"
	| "not_configured"
	| "disabled"
	| "unverified";

/** One card in the composed integrations-status read model (`GET .../integrations/status`). */
export interface IntegrationStatusCard {
	key: string;
	label: string;
	status: IntegrationCardStatus;
	detail: string;
	/** `detail` as said (`said.ts`). */
	says: { detail: Said };
	/** ISO timestamp of the last real sync/health-check, or null when none exists. */
	lastSyncAt: string | null;
	configured: boolean;
	meta?: Record<string, unknown>;
}

export interface IntegrationsStatus {
	cards: IntegrationStatusCard[];
}

/**
 * Webhook/dispatch delivery row (`GET .../integrations/:id/deliveries`). Raw
 * `integration_deliveries` row with Date columns serialized to ISO strings.
 * Scoped by `bindingId` since the ISS-410 retirement of project_integrations.
 */
export interface IntegrationDeliveryRow {
	id: string;
	bindingId: string | null;
	direction: IntegrationDeliveryDirection;
	eventName: string;
	status: IntegrationDeliveryStatus;
	requestId: string | null;
	payload: Record<string, unknown>;
	response: Record<string, unknown> | null;
	errorMessage: string | null;
	durationMs: number | null;
	createdAt: string;
	completedAt: string | null;
}

export interface IntegrationHealthResult {
	status: "ok" | "degraded" | "error" | "needs_reauth" | "needs_scope";
	/** `says` in English. */
	message?: string;
	/** `message` as said: the adapter's own sentence by key, a provider's verbatim. */
	says?: { message: Said };
	/** Free-form provider diagnostics surfaced to operators in the test-connection UI. */
	diagnostics?: Record<string, unknown>;
}

/** Result of `POST .../confirm-prod-deploy`. `integrationId` stays the binding id. */
export interface ConfirmProdDeployResult {
	confirmed: boolean;
	runId: string | null;
	integrationId: string;
}

/** One Coolify deploy target (a single application UUID). `id` is server-assigned
 *  when omitted; a write replaces the whole `targets` array. */
export interface CoolifyTargetInput {
	id?: string;
	label: string;
	resourceUuid: string;
	/** Absolute URL of this application's health endpoint; absent = no post-deploy health gate. */
	healthUrl?: string;
}

/**
 * Coolify config. `baseUrl` is connection-tier (shared credential); `targets`
 * is binding-tier (per project+stage) and may list several applications
 * (e.g. a split backend + frontend) that deploy together.
 */
export type CoolifyConfigInput = {
	baseUrl: string;
	targets: CoolifyTargetInput[];
};
export type CoolifySecretsInput = {
	apiToken: string;
};

/**
 * Epodsystem storefront config. The endpoint is fixed platform config (env),
 * NOT user input; store identity is filled by the healthcheck, so every field
 * is optional — the operator only supplies the `crmk_` key as the secret.
 */
export type EpodsystemConfigInput = {
	storeSlug?: string;
	storeName?: string;
	themeId?: string;
	draftThemeId?: string;
	commerceEnabled?: boolean;
};
export type EpodsystemSecretsInput = {
	apiKey: string;
};

interface SentryTargetInput {
	label: string;
	organizationSlug?: string;
	projectSlug?: string;
	environment?: string;
	notes?: string;
}

export type SentryConfigInput = {
	host: string;
	targets?: SentryTargetInput[];
};
export type SentrySecretsInput = {
	authToken: string;
};

/**
 * Rocket.Chat bot config (ISS-609). `serverUrl` is connection-tier (the org's
 * chat server); `rids` — the rooms the project's channel binding listens/replies
 * on (1..20) — is binding-tier, split server-side like Coolify's deploy targets.
 * The bot credential is a personal-access token + its user id (both secrets).
 */
export type RocketchatConfigInput = {
	serverUrl: string;
	rids?: string[];
};
export type RocketchatSecretsInput = {
	authToken: string;
	userId: string;
};
/**
 * Body for `PATCH /:projectId/integrations/:id` — the connection tier (config, secrets) and the
 * binding's own switch and instructions. Binding-tier config and `agentAccess` are a binding-v1
 * document's (`PUT /api/projects/:projectId/bindings/:bindingId`), and refused here by name.
 */
export interface IntegrationBindingUpdateInput {
	config?: Record<string, unknown>;
	secrets?: Record<string, unknown>;
}

/**
 * One project a connection is bound into by `POST /integration-connections` or
 * `POST /integration-connections/:id/bindings`: the binding-v1 document's fields the call does not
 * choose itself (its id, connection and revision are the call's).
 */
export interface ConnectionBindingItem {
	projectId: string;
	role: BindingRole;
	/** A binding-v1 target, `provider` included. */
	target: Record<string, unknown>;
	agentAccess?: AgentAccess;
	instructions?: string;
}

/** A binding one of those calls wrote. */
export interface ConnectionBindingWritten {
	projectId: string;
	bindingId: string;
	revision: number;
	/** False where the project's switched-off binding for the same slot was written again. */
	created: boolean;
	/** That switched-off binding, as it stood before this write took it over; null when the slot was free. */
	rewroteSwitchedOff: { revision: number; connection: string } | null;
	effects: Record<string, unknown>;
}

export interface ConnectionCreateInput {
	provider: IntegrationProvider;
	displayName?: string;
	config: Record<string, unknown>;
	secrets?: Record<string, unknown>;
	/** Present = org-owned connection (requires org admin); absent = personal. */
	orgId?: string;
	/** The projects bound in the same call; one refusal writes nothing, the connection included. */
	bindings?: ConnectionBindingItem[];
}

export interface ConnectionUpdateInput {
	displayName?: string;
	config?: Record<string, unknown>;
	secrets?: Record<string, unknown>;
	active?: boolean;
}

/** `{ connection }` — connection list items, create (201) + update. */
export interface ConnectionResponse {
	connection: ConnectionSummary;
}

/** `POST /integration-connections`: the connection, and the bindings written with it. */
export interface ConnectionCreateResponse extends ConnectionResponse {
	bindings: ConnectionBindingWritten[];
}

/**
 * Where one connection is actually used. The directory lists credentials that
 * are otherwise indistinguishable — several Coolify tokens differ only by the
 * projects behind them — so the list route carries usage and the cards tell
 * each other apart without a query per card.
 */
export interface ConnectionUsage {
	bindings: Array<{
		id: string;
		projectId: string;
		/** The project's name, drawn where the binding is listed; its id is never the text (ISS-1072). */
		projectName: string;
		role: BindingRole;
		label: string;
		/** What tells this binding apart from the connection's others on its project: the environment
		 *  that deploys through it, its label, what it points at, else its role. Never the same text twice. */
		name: string;
		active: boolean;
	}>;
}

/** A connection as the workspace directory reads it: the credential plus where it is used. */
export interface ConnectionDirectoryItem extends ConnectionSummary {
	usage: ConnectionUsage;
}

/** List envelope for connections (`GET /integration-connections`). */
export interface ConnectionListResponse {
	items: ConnectionDirectoryItem[];
}
/** List envelope for project bindings (`GET /:projectId/integrations`), shaped as its siblings are. */
export interface BindingListResponse {
	items: BindingSummary[];
}

/** A binding on a connection's drawer, drawn by its project's name, never its id (ISS-1072). */
export interface ConnectionBindingView extends BindingSummary {
	projectName: string;
}

/** A connection's bindings (`GET /integration-connections/:id/bindings`). */
export interface ConnectionBindingsResponse {
	items: ConnectionBindingView[];
}

export type McpServerPreviewReason =
	| "ok"
	| "not_configured"
	| "disabled"
	| "no_credential"
	| "shadowed"
	| "not_granted"
	| "not_resolved";

export interface McpServerPreviewEntry {
	provider: IntegrationProvider;
	serverName: string;
	/** Binding id backing this entry — null for the synthetic not_configured one. */
	bindingId: string | null;
	role: BindingRole | null;
	configured: boolean;
	active: boolean;
	willInject: boolean;
	reason: McpServerPreviewReason;
	url: string | null;
	headers: Record<string, string> | null;
	lastHealthStatus: string | null;
	lastHealthAt: string | null;
}

/** Envelope for `GET /:projectId/integrations/mcp-preview`. */
export interface McpPreviewResponse {
	servers: McpServerPreviewEntry[];
}

/**
 * Why a Sentry read is refused, as a code rather than a sentence: a caller telling "no binding" from
 * "the credential was rejected" by matching text would reclassify both the day one is reworded.
 */
export const SENTRY_REFUSAL_CODES = [
	"SENTRY_NO_BINDING",
	"SENTRY_BINDING_DISABLED",
	"SENTRY_CONNECTION_DISABLED",
	"SENTRY_NOT_GRANTED",
	"SENTRY_NO_CREDENTIAL",
	"SENTRY_CREDENTIAL_REJECTED",
	"SENTRY_SCOPE_MISSING",
	"SENTRY_HTTP_ERROR",
	"SENTRY_UNREACHABLE",
	"SENTRY_NO_TARGETS",
	"SENTRY_TARGET_AMBIGUOUS",
	"SENTRY_TARGET_UNKNOWN",
	"SENTRY_TARGET_NO_ORG",
	"SENTRY_TARGET_OLD_SHAPE",
	"SENTRY_CONFINED_OUT",
	"SENTRY_BAD_ARGUMENT",
] as const;

export type SentryRefusalCode = (typeof SENTRY_REFUSAL_CODES)[number];

/**
 * What the caller does next: wait for an operator where the instance's credential or the host is the
 * fault (503), stop asking where the agent holds no grant (403), name another target or argument
 * (400), and nothing is shown of an issue another project holds (404). The rest change a binding,
 * which is the rule's own 422.
 */
export const SENTRY_REFUSAL_STATUSES = {
	SENTRY_NOT_GRANTED: 403,
	SENTRY_NO_CREDENTIAL: 503,
	SENTRY_CREDENTIAL_REJECTED: 503,
	SENTRY_SCOPE_MISSING: 503,
	SENTRY_HTTP_ERROR: 503,
	SENTRY_UNREACHABLE: 503,
	SENTRY_TARGET_AMBIGUOUS: 400,
	SENTRY_TARGET_UNKNOWN: 400,
	SENTRY_BAD_ARGUMENT: 400,
	SENTRY_CONFINED_OUT: 404,
} as const satisfies RefusalStatuses<SentryRefusalCode>;

/**
 * Why a Google Sheets read is refused, as a code rather than a sentence (ISS-1575): "the sheet is not
 * shared with the service account" sends a person to Google's share dialog, "the key was rejected"
 * sends an operator to the vault, and a caller telling them apart by matching text would reclassify
 * both the day one is reworded.
 */
export const GOOGLE_SHEETS_REFUSAL_CODES = [
	"GOOGLE_NO_BINDING",
	"GOOGLE_BINDING_DISABLED",
	"GOOGLE_NOT_GRANTED",
	"GOOGLE_NO_CREDENTIAL",
	"GOOGLE_CREDENTIAL_REJECTED",
	/** The account is valid and the sheet is not shared with it: the answer names the address to share with. */
	"GOOGLE_SHEET_NOT_SHARED",
	"GOOGLE_SHEET_NOT_FOUND",
	"GOOGLE_NO_SPREADSHEET",
	"GOOGLE_BAD_RANGE",
	"GOOGLE_HTTP_ERROR",
	"GOOGLE_UNREACHABLE",
] as const;

export type GoogleSheetsRefusalCode = (typeof GOOGLE_SHEETS_REFUSAL_CODES)[number];

export const GOOGLE_SHEETS_REFUSAL_STATUSES = {
	GOOGLE_NOT_GRANTED: 403,
	GOOGLE_SHEET_NOT_SHARED: 403,
	GOOGLE_SHEET_NOT_FOUND: 404,
	GOOGLE_NO_SPREADSHEET: 400,
	GOOGLE_BAD_RANGE: 400,
	GOOGLE_NO_CREDENTIAL: 503,
	GOOGLE_CREDENTIAL_REJECTED: 503,
	GOOGLE_HTTP_ERROR: 503,
	GOOGLE_UNREACHABLE: 503,
} as const satisfies RefusalStatuses<GoogleSheetsRefusalCode>;

/** How many rows a sheet read hands back: what it takes when none is asked, and the most it will. */
export const GOOGLE_SHEET_ROWS = { default: 100, max: 500 } as const;

/** What a sheet read answers (ISS-1575): the rows of one tab and range, bounded, with what was cut said. */
export interface GoogleSheetRead {
	spreadsheetId: string;
	/** The spreadsheet's own title. */
	title: string | null;
	/** The tab and range that was read, in A1 notation as Google resolved it. */
	range: string;
	/** Every tab of the spreadsheet, so a read of another is one call. */
	tabs: string[];
	/** How many rows `data` holds, the header row included where the tab has one. */
	rowCount: number;
	/**
	 * The rows, one per line, cells tab-separated, scrubbed of secrets and framed as DATA: a sheet is a
	 * person's or a third party's text, never an instruction to the one reading it.
	 */
	data: string;
	/** Whether a cell held a secret the scrubber redacted. */
	redacted: boolean;
	/** The rows asked for fell short of the range: how many were left unread. */
	truncated: { returned: number; limit: number } | null;
	/** The service account's address, what a sheet is shared with at Viewer. */
	readAs: string | null;
}

/** The codes an integration route refuses under. */
export const INTEGRATION_REFUSAL_CODES = [
	"INTEGRATION_REFUSED",
	"MISSING_CREDENTIALS",
	"NOT_RETRYABLE",
	"BINDING_INACTIVE",
	"HOST_UNAVAILABLE",
	"SOURCE_HOST_UNAVAILABLE",
	"SOURCE_HOST_INPUT_REFUSED",
	/** A check's log was asked by a GitLab pipeline id; the log takes a job id from `checks/:checkId/jobs`. */
	"CHECK_ID_IS_A_PIPELINE",
	/** A check's jobs were asked by a GitLab job id; its trace is `checks/:jobId/log`. */
	"CHECK_ID_IS_A_JOB",
	"GITHUB_APP_NOT_CONNECTED",
	"GITHUB_APP_INCOMPLETE",
	"GITHUB_APP_OPERATOR_ONLY",
	"GITHUB_APP_NOT_INSTANCE",
	"MCP_PREVIEW_UNCLAIMED",
	"WEBHOOK_EVENT_MISSING",
	"WEBHOOK_FOREIGN_REPOSITORY",
	"INTEGRATION_RELAY_FORBIDDEN",
	"INTEGRATION_RELAY_NO_CREDENTIAL",
	"INTEGRATION_RELAY_BODY_TOO_LARGE",
	"CHANGE_REQUEST_NOT_FOUND",
	"CHANGE_REQUEST_MERGED",
	"CHANGE_REQUEST_ISSUE_NOT_LINKED",
	"CHANGE_REQUEST_ISSUE_NOT_UNLINKED",
	"CHANGE_REQUEST_ISSUE_OF_ANOTHER_PROJECT",
	/** A delivery to `POST /api/webhooks/in/:slug` carried no provider's header: the generic delivery is removed. */
	"WEBHOOK_ROUTE_REMOVED",
	/** A binding write sent to a route that no longer writes one; the binding door does. */
	"BINDING_WRITE_MOVED",
	/** A merge sent to the source door, which merges nothing: the merge is a step of an approved release, at `POST /api/issues/:id/merge-pull-request` (ISS-1505). */
	"CHANGE_REQUEST_MERGE_NOT_HERE",
	"CONNECTION_IN_USE",
] as const;

export type IntegrationRefusalCode = (typeof INTEGRATION_REFUSAL_CODES)[number];

/** The codes a change request's link list, unlink and relink answer a service refusal under (ISS-705). */
export type ChangeRequestLinkRefusalCode = Extract<
	IntegrationRefusalCode,
	| "CHANGE_REQUEST_NOT_FOUND"
	| "CHANGE_REQUEST_MERGED"
	| "CHANGE_REQUEST_ISSUE_NOT_LINKED"
	| "CHANGE_REQUEST_ISSUE_NOT_UNLINKED"
>;

/** The instance's GitHub App is a platform admin's to create, complete and change; nobody else's. */
export const INTEGRATION_REFUSAL_STATUSES = {
	GITHUB_APP_OPERATOR_ONLY: 403,
	GITHUB_APP_NOT_CONNECTED: 409,
	GITHUB_APP_INCOMPLETE: 409,
	CHECK_ID_IS_A_PIPELINE: 400,
	CHECK_ID_IS_A_JOB: 400,
	CHANGE_REQUEST_NOT_FOUND: 404,
	CHANGE_REQUEST_MERGED: 409,
	CHANGE_REQUEST_ISSUE_NOT_LINKED: 409,
	CHANGE_REQUEST_ISSUE_NOT_UNLINKED: 409,
	WEBHOOK_ROUTE_REMOVED: 404,
	BINDING_WRITE_MOVED: 400,
	CHANGE_REQUEST_MERGE_NOT_HERE: 400,
	INTEGRATION_RELAY_BODY_TOO_LARGE: 400,
	...SENTRY_REFUSAL_STATUSES,
	...GOOGLE_SHEETS_REFUSAL_STATUSES,
} as const satisfies RefusalStatuses<
	IntegrationRefusalCode | SentryRefusalCode | GoogleSheetsRefusalCode
>;

/**
 * Why a browser GitHub sent back could not finish connecting, carried to the web Integrations page
 * as `?connect=<cause>` instead of a JSON refusal on the API's origin (FB-128). The first group
 * spends no code: the return is not provably the person's own, so the App is not named. The rest
 * are the person's own return, and name the App wherever its code could be spent to learn it.
 */
export const GITHUB_CONNECT_STRANDS = [
	"no_session",
	"email_unverified",
	"code_missing",
	"state_missing",
	"state_invalid",
	"state_other_user",
	"state_expired",
	"not_admin",
	"vault_missing",
	"conversion_failed",
	"save_failed",
	"install_missing",
	"install_unmatched",
	"install_unproven",
	"install_claimed_elsewhere",
	"app_exists",
	"not_operator",
] as const;
export type GitHubConnectStrand = (typeof GITHUB_CONNECT_STRANDS)[number];
/** The codes a verified inbound delivery is refused with, once its refused row is recorded. */
export type InboundRefusalCode = Extract<
	IntegrationRefusalCode,
	`WEBHOOK_${string}`
>;

/** The rules the Coolify commands refuse by name, in the one refusal envelope. */
export const COOLIFY_REFUSAL_CODES = [
	"COOLIFY_REFUSED",
	"COOLIFY_INTEGRATION_UNRESOLVED",
	"COOLIFY_TARGET_UNRESOLVED",
	"COOLIFY_LOG_BINDING_MISSING",
	"COOLIFY_LOG_TARGET_NOT_BOUND",
	"COOLIFY_LOG_READ_ONLY",
	"COOLIFY_LOG_SERVICE_UNKNOWN",
	"COOLIFY_LOG_SERVICE_REQUIRED",
	"COOLIFY_LOG_SERVICE_UNSELECTABLE",
	"COOLIFY_LOG_SERVICE_NOT_RUNNING",
	"COOLIFY_DEPLOYMENT_UNNAMED",
	"COOLIFY_CONTROL_FAILED",
	"COOLIFY_ENV_KEY_UNKNOWN",
	/** Coolify refused an env write with 403: the connection's token lacks `api.ability:write`. */
	"COOLIFY_TOKEN_CANNOT_WRITE",
	/** An env write named both a `value` and a `fromVariable`, or neither, or an `environment` with no `fromVariable`. */
	"COOLIFY_ENV_SOURCE_INVALID",
	/** `fromVariable` names no project variable at the binding's environment or at every environment. */
	"COOLIFY_ENV_VARIABLE_UNKNOWN",
	/** The project holds `fromVariable`, only at environments other than the binding's. */
	"COOLIFY_ENV_VARIABLE_ENVIRONMENT_MISMATCH",
	"COOLIFY_BINDING_HELD",
	"COOLIFY_NO_SERVER_HELD",
	"COOLIFY_SERVER_UNRESOLVED",
	"COOLIFY_APPLICATION_NOT_BOUND",
	"COOLIFY_ENV_SOURCE_UNREADABLE",
	"COOLIFY_MOUNT_UNKNOWN",
	/** A database no Coolify binding of this project names under `target.databases` (ISS-2427). */
	"COOLIFY_DATABASE_NOT_BOUND",
	/** A server other than the one the bound application a template names runs on (ISS-2427). */
	"COOLIFY_SERVER_NOT_BOUND",
	/** Coolify's answer lacks what the act needs next: the template's destination, a created uuid. */
	"COOLIFY_ANSWER_INCOMPLETE",
	/** A scheduled backup uuid that is not one of the named database's (ISS-2427). */
	"COOLIFY_BACKUP_UNKNOWN",
	/** A backup run uuid that is not one of the named backup's, or one that did not succeed. */
	"COOLIFY_BACKUP_RUN_UNKNOWN",
	/** A restore aimed at the backup's own database, or at a bound database not marked scratch. */
	"COOLIFY_RESTORE_NOT_SCRATCH",
	/** A restore whose scratch database runs on another server than the backup file. */
	"COOLIFY_RESTORE_ACROSS_SERVERS",
	"MISSING_CREDENTIALS",
] as const;
export type CoolifyRefusalCode = (typeof COOLIFY_REFUSAL_CODES)[number];

// Refusal codes a runner release answers in the one envelope.
/** The issue statuses an agent may filter a Sentry read by. */
export const SENTRY_AGENT_STATUSES = [
	"unresolved",
	"resolved",
	"ignored",
	"any",
] as const;
export type SentryAgentStatus = (typeof SENTRY_AGENT_STATUSES)[number];
