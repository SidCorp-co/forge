import type { DesignRevisionState, DesignStatus } from "./design-status.js";
import { CHECKLIST_REFUSAL_CODES } from "./checklists.js";
import { PERMISSION_REFUSAL_CODES } from "./permissions.js";
import { SCHEMA_BASE } from "./project-config.js";
import type { RefusalStatuses } from "./refusal.js";
import type { RequirementState } from "./requirements.js";
import type { Said } from "./said.js";
import type { WaitingKind, WaitingOn } from "./standing.js";
import type { WorkflowHealthSummary } from "./workflow-health.js";
import { TEMPLATE_LIMITS } from "./workflow-template-schema.js";

/** The schema every design is written at: the version-2 workflow document, core's and a client's alike. */
export const WORKFLOW_V2_SCHEMA_ID = `${SCHEMA_BASE}/workflow-v2.json` as const;

/** The size caps a workflow-v2 document and an observation are refused over; the workflow-design guide lists each. */
export const WORKFLOW_LIMITS = {
	title: 120,
	summary: 400,
	does: 600,
	symbol: 200,
	reason: 400,
	steps: 40,
	after: 12,
	edges: 120,
	purpose: 400,
	io: 20,
	ioName: 120,
	owner: 120,
	sla: 60,
	contract: 400,
	mapping: 40,
	ref: 200,
	label: TEMPLATE_LIMITS.label,
	conditions: 30,
	tests: 30,
	lanes: 16,
	refs: 8,
	bases: 8,
	route: 200,
	values: 20,
	code: 40,
	protocol: 60,
} as const;

export interface WorkflowSummaryView {
	workflowId: string;
	flow: string;
	title: string;
	kind: string | null;
	template: { id: string; version: number } | null;
	status: string | null;
	revision: number;
	approvedRevision: number | null;
	stepCount: number;
	edgeCount: number;
	returnReason: string | null;
	writerName: string;
	updatedAt: string;
	/** The design's health counts and needs-you figure (workflow-step-health `d-list-summary`). */
	health: WorkflowHealthSummary;
}

export const DESIGN_VIEWS = ["summary", "steps", "full"] as const;

export const DESIGN_HEAD_FIELDS = [
	"workflowId",
	"flow",
	"status",
	"revision",
	"proposedRevision",
	"approvedRevision",
	"approver",
	"canDecide",
	"waitingOn",
] as const;

interface DesignHead {
	workflowId: string;
	flow: string;
	status: string | null;
	revision: number;
	proposedRevision: number | null;
	approvedRevision: number | null;
	approver: string;
	canDecide: boolean;
	waitingOn: WaitingOn<DesignWaitingKind>;
}

/** How the workflows list reads one design: the status it shows and a newer revision waiting on its approver. */
export interface DesignListReading {
	shown: DesignStatus | null;
	pendingRevision: number | null;
	waitingOn: WaitingOn<DesignWaitingKind>;
}

/**
 * Why one base a design declares refuses its approval: no such workflow, approved at another revision
 * than the pin while the pin is not its pending proposal (`stale`, the writer re-pins), proposed at
 * exactly the pinned revision (`proposed`, its approver decides it), or not approved at all.
 */
export type DesignBaseFaultState = "missing" | "stale" | "proposed" | "unapproved";

/** One declared base that refuses the approval, as `WORKFLOW_DESIGN_BASE_UNAPPROVED` carries it beside its detail. */
export interface DesignBaseFault {
	workflow: string;
	revision: number;
	state: DesignBaseFaultState;
	approvedRevision: number | null;
	designStatus: DesignStatus | null;
}

/** The refusal approving the proposed revision would meet on its bases now: its facts for a client to word, and core's sentence. */
export interface DesignApprovalBlock {
	code: "WORKFLOW_DESIGN_BASE_UNAPPROVED";
	revision: number;
	bases: DesignBaseFault[];
	detail: string;
}

/** A design whose declared base names this one at another revision than the proposed one, so approving it leaves that design on a stale base. */
export interface DesignLeftStale {
	workflowId: string;
	flow: string;
	revision: number;
	basedOnRevision: number;
}

/** One base a design declares, moved from the revision its approved revision pins to the one it is re-pinned on. */
export interface PinMove {
	workflow: string;
	from: number;
	to: number;
}

/**
 * A revision that differs from its design's approved revision only in the base revisions it pins,
 * read on the canonical design (`design.ts:fingerprintShape`): `changed` lists every path at which
 * the two differ, each a `/basedOn/<i>/revision`, and `fingerprint` is the design fingerprint they
 * share once the pins are set aside, the proof that nothing else changed.
 */
export interface PinOnlyChange {
	pins: PinMove[];
	changed: string[];
	fingerprint: string;
}

/** Where an act's pin-only revision comes from: written by the act from the approved one, or a pin-only proposal already filed. */
export type RepinSource = "approved" | "proposal";

/** One design the re-pin act would approve, in the order it approves them, every base before what builds on it. */
export interface RepinItem {
	workflowId: string;
	flow: string;
	/** The workflow revision read, which the act names back (compare-and-set). */
	revision: number;
	approvedRevision: number;
	source: RepinSource;
	/** The revision the act leaves approved. */
	approves: number;
	/** Who wrote a filed proposal; null where the act writes the re-pin. */
	proposedByName: string | null;
	pins: PinMove[];
	proof: { changed: string[]; fingerprint: string };
}

/** A design resting on the base's old revision that the act will not take, with the refusal naming why. */
export interface RepinRefused {
	workflowId: string;
	flow: string;
	revision: number;
	refusal: { code: DesignRefusalCode; path: string; detail: string; flow?: string };
}

/** `GET …/workflows/:base/design/repins`: what one act approving the base's pin-only dependents would do. */
export interface RepinPlan {
	base: { workflowId: string; flow: string; approvedRevision: number | null };
	canDecide: boolean;
	ready: RepinItem[];
	refused: RepinRefused[];
}

/** `POST …/workflows/:base/design/repins`: the act's id, which every decision it recorded names, and what it approved. */
export interface RepinActResult {
	act: string;
	base: { workflowId: string; flow: string; approvedRevision: number };
	approved: { workflowId: string; flow: string; revision: number; pins: PinMove[] }[];
	/**
	 * Designs the act was named that a sibling act already moved, by re-pins alone, onto every base's
	 * approved revision: nothing left to write, read now rather than refused stale (REQ-41 BC-23).
	 */
	alreadyFollowing: { workflowId: string; flow: string; revision: number }[];
}

export const DESIGN_WAITING_KINDS = [
	"you",
	"person",
	"agent",
	"none",
] as const satisfies readonly WaitingKind[];
export type DesignWaitingKind = (typeof DESIGN_WAITING_KINDS)[number];

export interface DesignRequirementLink {
	key: string;
	title: string;
	status: string;
	/** The state the requirement's own page shows (`requirements/standing.ts`): its stored status,
	 *  with an agreed one read as in delivery or delivered from its issues and proof. */
	state: RequirementState;
	pinnedRevision: number | null;
}

/** What a revision changes against the one before it: the steps by the words the design gives them, the lines by count. */
export interface RevisionChanges {
	steps: { added: string[]; removed: string[]; changed: string[] };
	edges: { added: number; removed: number; changed: number };
}

/** One field of a design that changed, as it read before and as it reads now. */
export interface DesignFieldChange {
	field: string;
	from: unknown;
	to: unknown;
}

/** What a revision changes against the one before it, line by line, from what to what (ISS-1545; the same read the room agent's workflow log carries). */
export interface DesignRevisionChange {
	header: DesignFieldChange[];
	steps: {
		added: { id: string; title: string }[];
		removed: { id: string; title: string }[];
		changed: { id: string; title: string; fields: DesignFieldChange[] }[];
	};
	edges: {
		added: string[];
		removed: string[];
		changed: { edge: string; from: unknown; to: unknown }[];
	};
}

/** What a kernel decision shows as its decider. */
export const KERNEL_DECIDER_NAME = "Forge (pin-only)";

export interface DesignRevisionSummary {
	revision: number;
	designIssueId: string | null;
	proposedBy: string | null;
	proposedByName: string | null;
	proposedAt: string;
	decision: string | null;
	decidedBy: string | null;
	/** `person` names `decidedBy`; `kernel` is Forge's own approval and names no user. */
	decidedKind: "person" | "kernel" | null;
	decidedByName: string | null;
	decidedAt: string | null;
	reason: string | null;
	/** Why the writer changed the design (REQ-116 BC-3); null on a revision written without one. */
	why?: string | null;
	/** The revision `change` is read against; null on the first. */
	fromRevision?: number | null;
	/** What this revision changes, from what to what, against `fromRevision`; null where either document no longer reads as a design. */
	change?: DesignRevisionChange | null;
	/** `reason` as said (`said.ts`): Forge's own sentence by key, a decider's words verbatim; null where none was given. */
	says: { reason: Said | null };
	state: DesignRevisionState;
	stepCount: number;
	/** Against the revision before it; null on the first, or where either document no longer reads as a design. */
	changes: RevisionChanges | null;
}

export interface DesignBuild {
	issueId: string;
	displayId: string;
	title: string;
	status: string;
	/** The revision approved when the issue was linked as this design's build, read off the
	 *  decisions' own times; null where none was approved then. */
	builtAgainst: number | null;
	/** The steps of the design this build names (`workflow_builds.step_ids`); empty where it names none. */
	stepIds: string[];
	/** The observed steps it removes or rebuilds (`workflow_builds.observed_step_ids`); empty where none. */
	observedStepIds: string[];
}

/** The design's working document as it stands now, at its own revision, proposed or not: a
 *  draft never proposed has no entry in `revisions`, and this is the document it is redrawn from. */
export interface DesignCurrentSummary {
	revision: number;
	stepCount: number;
	edgeCount: number;
	updatedAt: string;
}

export interface DesignSummaryView extends DesignHead {
	current: DesignCurrentSummary;
	revisions: DesignRevisionSummary[];
	builds: DesignBuild[];
}

export interface DesignStepsView extends DesignSummaryView {
	document: {
		revision: number;
		stepCount: number;
		edgeCount: number;
		from: number;
		to: number;
		steps: unknown[];
		edges: unknown[];
	};
}

export const WORKFLOW_REFUSAL_CODES = [
	"WORKFLOW_KIND_UNKNOWN",
	"WORKFLOW_STEP_DUPLICATE",
	"WORKFLOW_AFTER_DANGLING",
	"WORKFLOW_AFTER_CYCLE",
	"WORKFLOW_EDGE_DANGLING",
	"WORKFLOW_EDGE_UNDRAWN",
	"WORKFLOW_EDGE_DUPLICATE",
	"WORKFLOW_EDGE_RETURN_FORWARD",
	"WORKFLOW_EDGE_REEVALUATES_FORWARD",
	"WORKFLOW_EDGE_FIELD_MISSING",
	"WORKFLOW_EDGE_KIND_NOT_IN_TEMPLATE",
	"WORKFLOW_TEMPLATE_MISSING",
	"WORKFLOW_TEMPLATE_UNKNOWN",
	"WORKFLOW_DESIGN_ISSUE_IS_BUILD",
	"WORKFLOW_DESIGN_ISSUE_REQUIRED",
	"WORKFLOW_DESIGN_WITHDRAWN",
	"WORKFLOW_NODE_TYPE_NOT_IN_TEMPLATE",
	"WORKFLOW_NODE_FIELD_MISSING",
	"WORKFLOW_BAND_MISMATCH",
	"WORKFLOW_TEMPLATE_RULE",
	"WORKFLOW_EDGE_ENDPOINT_NOT_IN_KIND",
	"WORKFLOW_EDGE_KIND_NONE",
	"WORKFLOW_EDGE_KIND_AMBIGUOUS",
	"WORKFLOW_NODE_NOT_ENTRY",
	"WORKFLOW_NODE_TYPE_COUNT",
	"WORKFLOW_NODE_LINES",
	"WORKFLOW_NODE_FIELD_NOT_UNIQUE",
	"WORKFLOW_NODE_VALUE_NOT_IN_VOCABULARY",
	"WORKFLOW_REF_NOT_ALLOWED",
	"WORKFLOW_REF_DANGLING",
	"WORKFLOW_REF_TARGET_MISMATCH",
	"WORKFLOW_REF_MISSING",
	"WORKFLOW_BASE_SELF",
	"WORKFLOW_BASE_DUPLICATE",
	"WORKFLOW_BASE_UNKNOWN",
	"WORKFLOW_DUPLICATE",
	"WORKFLOW_IDENTITY_IMMUTABLE",
	"REQUIREMENT_BINDING_NOT_INDEXED",
	"PATH_OUTSIDE_REPO",
	"PROJECT_ID_IMMUTABLE",
] as const;
export type WorkflowRefusalCode = (typeof WORKFLOW_REFUSAL_CODES)[number];

export const DESIGN_REFUSAL_CODES = [
	"WORKFLOW_DESIGN_NOT_PROPOSED",
	"WORKFLOW_DESIGN_REVISION_STALE",
	"WORKFLOW_DESIGN_REASON_MISSING",
	"WORKFLOW_DESIGN_ALREADY_PROPOSED",
	"WORKFLOW_DESIGN_ALREADY_APPROVED",
	"WORKFLOW_DESIGN_UNCHANGED",
	"WORKFLOW_DESIGN_BASE_UNAPPROVED",
	"WORKFLOW_REPIN_PENDING_CHANGE",
	"WORKFLOW_REPIN_NOT_DEPENDENT",
	"WORKFLOW_REPIN_RING_HELD",
	"WORKFLOW_DESIGN_ISSUE_IS_BUILD",
	"WORKFLOW_DESIGN_ISSUE_REQUIRED",
	"WORKFLOW_BUILD_ALREADY_LINKED",
	"WORKFLOW_NODE_UNKNOWN",
	"WORKFLOW_NODE_AMBIGUOUS",
	// withdrawing a design (`POST …/design/withdraw`), and any write to one already withdrawn
	"DESIGN_WITHDRAW_APPROVED",
	"DESIGN_WITHDRAW_PINNED",
	"DESIGN_ALREADY_WITHDRAWN",
	"WORKFLOW_DESIGN_WITHDRAWN",
	// an approve is judged by the workflow approval checklist (`checklist-registry.ts`)
	...CHECKLIST_REFUSAL_CODES,
	...PERMISSION_REFUSAL_CODES,
] as const;
export type DesignRefusalCode = (typeof DESIGN_REFUSAL_CODES)[number];
export const DESIGN_REFUSAL_STATUSES = {
	WORKFLOW_DESIGN_REVISION_STALE: 409,
	DESIGN_ALREADY_WITHDRAWN: 409,
	WORKFLOW_DESIGN_WITHDRAWN: 409,
} as const satisfies RefusalStatuses<DesignRefusalCode>;

/** A traced design, requirement or pinned contract a job cannot be given; the job is refused by name. */
export const ARTIFACT_CONTEXT_REFUSAL_CODES = [
	"ARTIFACT_CONTEXT_UNLOADABLE",
	"ARTIFACT_CONTEXT_OVER_BUDGET",
	"REQUIREMENT_REVISION_NOT_CURRENT",
	"REQUIREMENT_NOT_AGREED",
] as const;
export type ArtifactContextRefusalCode =
	(typeof ARTIFACT_CONTEXT_REFUSAL_CODES)[number];
