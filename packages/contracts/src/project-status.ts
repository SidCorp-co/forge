// One read of how a project stands (`GET /api/projects/:id/status`, JU-1, JU-3, JU-4, JU-10): what
// shipped, what is in flight, what waits on whom, how far requirements are proven, the next release
// and the roadmap. Core assembles it from the read models the dashboard, Releases and Requirements
// already draw, so a status report and the screens it summarises cannot disagree. Every section
// carries `asOf`, the moment its own read answered, and a forecast carries its own label.

import type {
	DeliveryForecast,
	ForecastLate,
	ForecastMove,
	IssueProgress,
	ScopeForecast,
} from "./forecast.js";
import type { IssueStatus } from "./issue-machine.js";
import type { NeedsYouAreaKey, NeedsYouEntity } from "./needs-you.js";
import type { NeedsYouDecisionGroup } from "./needs-you-decisions.js";
import type {
	LiveRelease,
	ReleaseContentGroup,
	ReleaseState,
	ReleaseVerified,
} from "./releases.js";
import type { RequirementState } from "./requirements.js";
import type { RuleLedgerRef } from "./rule-card.js";
import type { Said } from "./said.js";
import type { WaitingKind, WaitingOn } from "./standing.js";
import type { StandingSubjectKind, StuckCode } from "./steward.js";
import type { WrittenLang } from "./written-lang.js";

export const PROJECT_STATUS_DAYS_DEFAULT = 7;
export const PROJECT_STATUS_DAYS_MAX = 90;
/** The most rows any one list of the read carries; its count says how many there were. */
export const PROJECT_STATUS_ROWS = 25;

export const PROJECT_STATUS_QUERY_SHAPE = `days? — a whole number of days, 1..${PROJECT_STATUS_DAYS_MAX} (default ${PROJECT_STATUS_DAYS_DEFAULT}): the window "shipped" and "decided" are read over`;

/** The moment a section's read answered. */
interface Stamped {
	asOf: string;
}

export interface StatusShippedRelease {
	version: string;
	releasedAt: string;
	/** The name it was cut with (REQ-40 BC-14); null on one cut without. */
	name: string | null;
	issueCount: number;
	/** The requirements its issues serve, by key. */
	requirements: string[];
	/** Its issues, grouped by the requirement each serves. */
	contents: ReleaseContentGroup[];
	verified: ReleaseVerified;
}

/** What reached people inside the window: shipped releases, newest first. */
export interface StatusShipped extends Stamped {
	since: string;
	/** The newest shipped release, inside the window or not; null where nothing has ever shipped. */
	latest: StatusShippedRelease | null;
	/**
	 * What production serves and what its release record shipped (ISS-1189); null where it serves no
	 * version Forge read. Absent on a report stored before it.
	 */
	live?: LiveRelease | null;
	releases: StatusShippedRelease[];
	/** Every shipped release in the window; `releases` carries at most PROJECT_STATUS_ROWS. */
	releaseCount: number;
	issueCount: number;
	/** Requirements delivered in full inside the window: the last issue shipped AND every live criterion proven (`provenInFull`). */
	requirementsShipped: { key: string; title: string; at: string }[];
	/**
	 * Requirements whose last issue shipped inside the window while a live criterion is still unproven:
	 * shipped, not delivered in full. Absent on a report stored before the proof rule.
	 */
	requirementsAwaitingProof?: {
		key: string;
		title: string;
		at: string;
		proven: number;
		total: number;
	}[];
}

/** Delivered in full: at least one live criterion, and every one proven. The status read and a release's `completes` read the same rule. */
export const provenInFull = (c: { proven: number; total: number }): boolean =>
	c.total > 0 && c.proven === c.total;

export interface StatusInFlightIssue {
	key: string;
	title: string;
	/** The language the title was written in; null when not kept. */
	titleLang: WrittenLang | null;
	status: IssueStatus;
	waitingOn: WaitingOn;
}

/** Open work by stage, and the issues a run is on right now. */
export interface StatusInFlight extends Stamped {
	byStatus: { status: IssueStatus; count: number }[];
	open: number;
	/** Issues a job or run is queued or running on. */
	running: StatusInFlightIssue[];
	runningCount: number;
	/** Fewer issues were read than are open, so `byStatus` counts the read rows only. */
	truncated: boolean;
}

export interface StatusWait {
	area: NeedsYouAreaKey;
	entity: NeedsYouEntity;
	key: string;
	title: string;
	/** The language `title` was written in; null when Forge composed it or the language was not kept. */
	titleLang: WrittenLang | null;
	waitingOn: WaitingOn;
	touchedAt: string | null;
	/** `title` as said (`said.ts`): a writer's words verbatim, Forge's own by key. */
	says: { title: Said };
}

/** One person (or role a person holds) and how many member asks wait on them. */
export interface StatusWaitPerson {
	kind: WaitingKind;
	who: string;
	says: { who: Said };
	count: number;
}

/**
 * Every member ask (`NEEDS_YOU_AREA_SPACE` = asks) whose turn is a person's, grouped by that person:
 * `byPerson` the one owing most first, and `people` the rows in that grouping, each person's oldest
 * first. Ops upkeep (agent reports, schedules, contracts) is Development's and never listed here.
 */
export interface StatusWaits extends Stamped {
	people: StatusWait[];
	/** The persons `people` is grouped by, in its order; absent on a report stored before the grouping. */
	byPerson?: StatusWaitPerson[];
	peopleCount: number;
}

/** Where a stuck item opens: the requirement's, feedback item's or issue's own page. */
export const statusItemHref = (
	slug: string,
	kind: StandingSubjectKind,
	key: string,
): string =>
	`/projects/${encodeURIComponent(slug)}/${kind === "requirement" ? "requirements" : kind === "feedback" ? "feedback" : "issues"}/${encodeURIComponent(key)}`;

/** One item the standing read reads stuck (REQ-48 BC-8): why in one sentence, and the steward's line. */
export interface StatusStuckItem {
	kind: StandingSubjectKind;
	key: string;
	title: string;
	code: StuckCode;
	/** The stuck reading's one BA sentence (`StuckReading.reason`). */
	reason: string;
	/** The issue it was carried from, where it was (BC-9). */
	via: string | null;
	since: string;
	/** Line 1 of its current steward note; null where none is written or it is stale. */
	note: string | null;
	href: string;
	says: { reason: Said };
}

/** Every stuck item of the project, oldest first; the report leads with it (REQ-48 chat report). */
export interface StatusStuck extends Stamped {
	/** Every stuck requirement, then other stuck items up to `PROJECT_STATUS_ROWS` rows. */
	items: StatusStuckItem[];
	/** Every stuck item, the ones `items` leaves out among them. */
	count: number;
}

/** One decision the viewer owes, with the answer recommended and its act (BC-11). */
export interface StatusDecision {
	group: NeedsYouDecisionGroup;
	key: string;
	title: string;
	question: string;
	/** The recommended answer's label, or null where none is offered. */
	recommended: string | null;
	stuck: boolean;
	dueAt: string | null;
	href: string | null;
}

/** The viewer's Needs you: the first `NEEDS_YOU_PERSON_CAP` decisions, the rest counted, never dropped. */
export interface StatusNeedsYou extends Stamped {
	decisions: StatusDecision[];
	more: number;
	total: number;
}

export interface StatusRequirement {
	key: string;
	title: string;
	state: RequirementState;
	/** BCs of the shown revision holding a passing traced verdict, of all its BCs. */
	criteria: { proven: number; total: number };
	/** Its issues in the one progress vocabulary: shipped, landed awaiting release, to do (`IssueProgress`). */
	progress: IssueProgress;
	waitingOn: WaitingOn;
	/** When the last of its issues is in people's hands; null where it holds no open work. */
	delivery: DeliveryForecast | null;
	/** How its forecast last moved and why (`ScopeForecast.moved`); absent on a report stored before moves were kept. */
	moved?: ForecastMove | null;
}

/** Requirements on the delivery line, and how many of their criteria are proven. */
export interface StatusRequirements extends Stamped {
	proven: number;
	total: number;
	byState: { state: RequirementState; count: number }[];
	items: StatusRequirement[];
}

/**
 * The release nearest people's hands: one already cut and on its way (`in_progress`,
 * `awaiting_approval`, `returned`) before the draft, since a cut release reaches people first.
 */
export interface StatusNextRelease extends Stamped {
	version: string | null;
	state: ReleaseState | null;
	/** Its issues in the one progress vocabulary; all zero where no release is on its way. */
	progress: IssueProgress;
	requirements: string[];
	/** The draft's forecast; null for a release already cut, which the forecast does not model. */
	forecast: ScopeForecast | null;
	/** Whose act moves it next: the cut release's own turn, or whoever cuts the draft. */
	turn: { who: string; act: string; says: { who: Said; act: Said } } | null;
	/** The draft collecting behind a release already cut. */
	behind: { version: string; issueCount: number } | null;
}

export interface StatusLateItem {
	kind: "requirement" | "feedback" | "release";
	key: string;
	title: string;
	late: ForecastLate;
}

export interface StatusLate extends Stamped {
	items: StatusLateItem[];
}

export {
	ROADMAP_HORIZONS,
	type RoadmapHorizon,
} from "./requirement-roadmap.js";

export interface RoadmapItem {
	key: string;
	title: string;
	state: RequirementState;
	delivery: DeliveryForecast | null;
	/** How its forecast last moved and why (`ScopeForecast.moved`); absent on a report stored before moves were kept. */
	moved?: ForecastMove | null;
	deferral: {
		reason: string;
		targetPhase: string | null;
		deferredAt: string;
	} | null;
}

export interface StatusRoadmap extends Stamped {
	now: RoadmapItem[];
	next: RoadmapItem[];
	later: RoadmapItem[];
}

/**
 * A deploy binding the project holds with no production environment declared (ISS-1488): its
 * releases cannot read shipped until one is. `detail` says what to declare, `says` the same by key.
 */
export interface StatusDeployGap extends Stamped {
	code: "PRODUCTION_ENVIRONMENT_NOT_DECLARED";
	detail: string;
	says: { detail: Said };
}

/**
 * The rules no harness holds (ISS-1539, REQ-117 BC-1): rules recorded on the project with no spec card,
 * so only a prompt line or a memory holds them. Present only while one stands; `rules` names EVERY
 * one, by slug (no cap: a count with no way to the rest is the defect, ISS-1539), so `rules.length`
 * equals `count`. Observed, never refused.
 */
/**
 * The check behind the list (ISS-1539 criterion 2): `rule_without_card`, red naming each rule that holds
 * no card now. `firstSeen` is the day the daily run first recorded the rule (null until a run has);
 * `lastFoundAt` is when it last recorded one (null before its first).
 */
export interface StatusRuleCheck {
	check: "rule_without_card";
	lastFoundAt: string | null;
	red: { slug: string; firstSeen: string | null }[];
}

export interface StatusUnheldRules extends Stamped {
	/** The check the daily run keeps over these rules, readable on the running build (ISS-1539 criterion 2). */
	checked: StatusRuleCheck;
	count: number;
	/** Every rule of the project, held or not, for the share. */
	total: number;
	/** Each with where it is held (`org` for a ruling of the project's org injected into every prompt), its level (`none`) and its owner. */
	rules: RuleLedgerRef[];
	detail: string;
}

/**
 * The product debt of the project (ISS-1544, REQ-115 BC-2, BC-5): work that went on before its product
 * phase, as the daily run counts it. Present only while the debt is above zero. `sharePercent` is open
 * work linked to a requirement over all open work; the other figures are the counts behind it.
 * Observed, never refused: the fast route stays open.
 */
export interface StatusProductDebt extends Stamped {
	/** Unlinked open work, draft requirements and workflows touched and not updated, added. */
	total: number;
	sharePercent: number;
	feedbackOpen: number;
	feedbackUnlinked: number;
	issuesOpen: number;
	issuesUnlinked: number;
	requirementsDraft: number;
	requirementsAgreed: number;
	workflowsNotUpdated: number;
	detail: string;
}

/** One UTC day's case counts, by the day the case resolved or the owner answered. */
export interface StatusCaseDay {
	day: string;
	resolved: number;
	rounds: number;
	outcomePosts: number;
	resolvedWithoutOwner: number;
	escalationsAnswered: number;
}

/**
 * The case measures (ISS-1536, REQ-110), counted from the case record over the window. A ROUND is a
 * `wait` message made before the case's outcome: each hand of the case to another seat. An OUTCOME
 * POST is a `resolve` message. A case resolves WITHOUT AN OWNER when its log holds no escalation (a
 * wait carrying options, the only wait on the owner) and no owner message. An ESCALATION is answered
 * by the owner's next message; its age runs from the escalation to that answer. Present only while a
 * case resolved or an escalation was answered in the window. Counts, never thresholds.
 */
export interface StatusCases extends Stamped {
	resolved: number;
	rounds: number;
	/** Rounds over resolved cases, or null with none. */
	roundsPerCase: number | null;
	outcomePosts: number;
	/** Outcome posts over resolved cases: one is the target. */
	outcomePostsPerCase: number | null;
	resolvedWithoutOwner: number;
	escalationsAnswered: number;
	escalationAgeMsMean: number | null;
	escalationAgeMsMax: number | null;
	byDay: StatusCaseDay[];
}

export interface ProjectStatus {
	projectId: string;
	slug: string;
	name: string;
	/** When the read began; each section's `asOf` says when its own figure answered. */
	asOf: string;
	days: number;
	viewer: { id: string; name: string | null };
	/** What is stuck, and what the viewer owes: the two the report leads with (REQ-48). Absent on a report stored before them. */
	stuck?: StatusStuck;
	needsYou?: StatusNeedsYou;
	/** Present only while the project holds a deploy binding and declares no production environment. */
	deployGap?: StatusDeployGap;
	/** Present only while a rule holds no spec card. */
	unheldRules?: StatusUnheldRules;
	/** Present only while the project's product debt is above zero. */
	productDebt?: StatusProductDebt;
	/** Present only while a case resolved or an escalation was answered in the window. */
	cases?: StatusCases;
	shipped: StatusShipped;
	inFlight: StatusInFlight;
	waits: StatusWaits;
	requirements: StatusRequirements;
	nextRelease: StatusNextRelease;
	late: StatusLate;
	roadmap: StatusRoadmap;
}
