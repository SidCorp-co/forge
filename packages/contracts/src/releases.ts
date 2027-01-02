// one declaration of the release read model (REQ-11 BC-6, BC-12, ISS-71): core derives every
// fact in `release-batch/release-view.ts` and `release-batch/versions.ts`, and the Releases list,
// peek and page draw them, so a state keeps one badge and nobody derives whom a release waits on in
// the browser.

import { CHECKLIST_REFUSAL_CODES } from "./checklists.js";
import { type GateSwitches, projectGate } from "./gate-profiles.js";
import type { CriterionStanding, IssueStatusTone } from "./issue-vocabulary.js";
import type {
	ArtifactChange,
	LandingArtifact,
	LandingSurface,
} from "./landing-artifacts.js";
import type { RefusalStatuses } from "./refusal.js";
import type {
	BcVerdict,
	CriteriaCoverage,
	RequirementState,
} from "./requirements.js";
import type { Said } from "./said.js";
import type {
	Standing,
	StandingGroup,
	StandingGroupLabels,
	WaitingKind,
	WaitingOn,
} from "./standing.js";

export const VERSION_STATUSES = [
	"in_progress",
	"awaiting_approval",
	"returned",
	"shipped",
	"landed",
	"failed",
	"aborted",
] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const RELEASE_STATES = ["draft", ...VERSION_STATUSES] as const;
export type ReleaseState = (typeof RELEASE_STATES)[number];

export const RELEASE_STATE_LABELS: Record<ReleaseState, string> = {
	draft: "Draft",
	in_progress: "In progress",
	awaiting_approval: "Awaiting approval",
	returned: "Returned",
	shipped: "Shipped",
	landed: "Landed",
	failed: "Failed",
	aborted: "Aborted",
};

export const RELEASE_STATE_TONES: Record<ReleaseState, IssueStatusTone> = {
	draft: "neutral",
	in_progress: "run",
	awaiting_approval: "you",
	returned: "err",
	shipped: "ready",
	landed: "neutral",
	failed: "err",
	aborted: "neutral",
};

export const RELEASE_STATE_GLYPHS: Record<ReleaseState, string> = {
	draft: "○",
	in_progress: "●",
	awaiting_approval: "↑",
	returned: "↺",
	shipped: "✓",
	landed: "↓",
	failed: "×",
	aborted: "–",
};

export const RELEASE_STATE_HINTS: Record<ReleaseState, string> = {
	draft: "draft: merged issues wait at the gate; no version holds them yet",
	in_progress:
		"in_progress: a release run is promoting, deploying or verifying the version",
	awaiting_approval:
		"awaiting_approval: no production act is taken until an admin approves",
	returned:
		"returned: an admin sent it back; the master answers before asking again",
	shipped: "shipped: the release run stamped the version released",
	landed: "landed: it landed on a branch production does not deploy from",
	failed: "failed: the release run ended without shipping",
	aborted: "aborted: the release run was stopped on purpose",
};

export const RELEASE_ATTENTION_GROUPS = [
	"needs_you",
	"moving",
	"waiting",
	"queued",
	"stuck",
	"done",
	"stopped",
] as const satisfies readonly StandingGroup[];
export type ReleaseAttentionGroup = (typeof RELEASE_ATTENTION_GROUPS)[number];

export const RELEASE_ATTENTION_LABELS: StandingGroupLabels<ReleaseAttentionGroup> =
	{
		needs_you: {
			label: "Needs you",
			tone: "you",
			collapsed: false,
		},
		moving: {
			label: "Moving",
			tone: "run",
			collapsed: false,
		},
		waiting: {
			label: "Someone else’s turn",
			tone: "neutral",
			collapsed: false,
		},
		queued: {
			label: "Queued",
			tone: "neutral",
			collapsed: false,
		},
		stuck: {
			label: "Stuck",
			tone: "err",
			collapsed: false,
		},
		done: {
			label: "Shipped",
			tone: "done",
			collapsed: false,
		},
		stopped: {
			label: "Stopped",
			tone: "neutral",
			collapsed: true,
		},
	};

export const RELEASE_WAITING_KINDS = [
	"you",
	"person",
	"agent",
	"system",
	"none",
] as const satisfies readonly WaitingKind[];
export type ReleaseWaitingKind = (typeof RELEASE_WAITING_KINDS)[number];

export interface ReleasePerson {
	id: string;
	name: string;
	kind: "human" | "agent";
}

/**
 * What a release, or one issue it carries, proves of its criteria, by the verified rule (core
 * contracts `verified-rule.ts:verifiedOf`, REQ-35 decision 7b261fca): `unproven` is judged and not proven — a pass
 * the rule does not count, or one an owner's decision accepts (REQ-36 BC-22) — never "not judged yet",
 * so a shipped release owes no live verdict on it.
 */
export const RELEASE_PROOFS = [
	"proven",
	"failing",
	"open",
	"unproven",
	"unrecorded",
] as const;
export type ReleaseProof = (typeof RELEASE_PROOFS)[number];

export const RELEASE_PROOF_LABELS: Record<ReleaseProof, string> = {
	proven: "Proven",
	failing: "Failing",
	open: "Not judged",
	unproven: "Judged, not proven",
	unrecorded: "No criteria",
};

export const RELEASE_PROOF_TONES: Record<ReleaseProof, IssueStatusTone> = {
	proven: "ready",
	failing: "err",
	open: "neutral",
	unproven: "neutral",
	unrecorded: "neutral",
};

export interface ReleaseCriteriaTotals {
	/** Proven by the verified rule: a pass it counts. */
	proven: number;
	/** A fail or a short (`releaseCriterionCountOf`): a short holds an issue's close as a fail does (ISS-1989). */
	failing: number;
	/** Not judged on the build: no verdict, skipped, or unresolved. */
	open: number;
	/** Judged and not proven: a pass the verified rule does not count, or one accepted on an owner's decision (REQ-36 BC-22). */
	unproven: number;
	total: number;
}

export type ReleaseCriterionCount = Exclude<ReleaseProof, "unrecorded">;

export function releaseCriterionCountOf(c: {
	proven: boolean;
	standing: string | null;
}): ReleaseCriterionCount {
	if (c.proven) return "proven";
	if (c.standing === "fail" || c.standing === "short") return "failing";
	return c.standing === "pass" || c.standing === "accepted"
		? "unproven"
		: "open";
}

export interface ReleaseContentIssue {
	/** The issue's id, what a cut names it by (`POST …/release-batches {issueIds}`). */
	id: string;
	key: string;
	title: string;
	status: string;
	proof: ReleaseProof;
	/** The change request that delivers it, where one is linked (REQ-63 BC-5). */
	changeRequest: ReleaseChangeRequest | null;
	/** Where every criterion still open stands `skipped` at this release's build, what each skip names missing; null otherwise (ISS-1218). */
	unreached: string[] | null;
}

export interface ReleaseContentGroup {
	requirement: { key: string; title: string } | null;
	issues: ReleaseContentIssue[];
}

export interface ReleaseSplit {
	/** Oldest merge first, at most RELEASE_ROSTER_LIMIT. */
	issueIds: string[];
	/** How many stay at the release gate for the next release. */
	rest: number;
}

/**
 * What outside Forge can carry a release's version once an attempt has worn it (ADR 0011): a pushed
 * `tag`, a release `commit` on a branch (its changelog entry or version bump), a published
 * `artifact` (a package, an image, a storefront release that names the version), or a `notice` sent
 * to people. Any one of them makes the next attempt take a new version, and the page names it.
 */
export const RELEASE_VERSION_CARRIER_KINDS = [
	"tag",
	"commit",
	"artifact",
	"notice",
] as const;
export type ReleaseVersionCarrierKind =
	(typeof RELEASE_VERSION_CARRIER_KINDS)[number];

export interface ReleaseVersionCarrier {
	kind: ReleaseVersionCarrierKind;
	/** As the outside world names it: `v0.3.0`, `@acme/app@0.3.0`, "release notes emailed to customers". */
	name: string;
}

/**
 * How an attempt came to wear its version: `first` cut of a roster nothing cut before, `reused` from
 * the attempt before it on the same roster, `bumped` past it because something outside Forge
 * carries that one, another release already wears it, the declared prerelease line moved off it, or
 * an attempt has since claimed a higher one; `given` by the agent that recorded the release it
 * shipped (ISS-851) or named it at the cut (ISS-1034); `unrecorded` on a run cut before the rule
 * was recorded on the run.
 */
export const RELEASE_VERSION_DECISIONS = [
	"first",
	"reused",
	"bumped",
	"given",
	"unrecorded",
] as const;
export type ReleaseVersionDecision = (typeof RELEASE_VERSION_DECISIONS)[number];

export const RELEASE_BUMPS = ["patch", "minor"] as const;
export type ReleaseBump = (typeof RELEASE_BUMPS)[number];

export interface ReleaseVersionChoice {
	step: ReleaseBump | "first" | "line" | "core" | "reused" | "given";
	why: string;
}

export interface ReleaseVersionRule {
	decided: ReleaseVersionDecision;
	/** The version the attempt before this one wore; null on a first cut and where unrecorded. */
	from: string | null;
	/** Where `bumped` for what carries `from`: each artifact, as recorded. */
	carriers: ReleaseVersionCarrier[];
	/** Where `bumped` because the prerelease line moved: the line now declared, `<of>-<label>`. */
	line: string | null;
	/** Where `bumped` because another release's attempt already wears `from` (one cut before ADR 0011 handed it on). */
	taken: boolean;
	/** Where `bumped` because an attempt had since claimed a version above `from`: that highest version (ISS-586). */
	overtaken: string | null;
}

/**
 * An attempt's abort as its run recorded it (`metadata.abort`, `metadata.carried`): what a run's
 * `/state` and its release's attempts both read. `recorded: false` is a run cancelled with no abort
 * on record, said by name so it never reads the same as an explained one.
 */
export type ReleaseAbortView =
	| {
			recorded: true;
			/** The abort's own reason, word for word. */
			reason: string;
			/** Who aborted it: a person by name, an agent by its handle; null where the record names nobody Forge knows. */
			by: ReleasePerson | null;
			at: string | null;
			/** Who must act before the roster can release, and what they owe; null where the abort named nobody. */
			blocker: { owes: ReleaseHoldOwer; waitingFor: string } | null;
			/** Whether it said it pushed anything for this release; null where it did not say. */
			pushed: boolean | null;
			/** Where the abort left the roster: `held` at the release step, still `returning` to the gate, or `released` there. */
			roster: "held" | "returning" | "released";
			/** What outside Forge carries this attempt's version: `[]` where it was said nothing does, `null` where nobody said. */
			carried: ReleaseVersionCarrier[] | null;
	  }
	| { recorded: false; says: string };

/**
 * How a cut was made, recorded on its run when it was cut (ISS-1153): `person` by someone's own act,
 * `automatic` by Forge's release sweep or a schedule's tick, which names no person.
 */
export const RELEASE_CUT_AS = ["person", "automatic"] as const;
export type ReleaseCutAs = (typeof RELEASE_CUT_AS)[number];

/** One attempt at a release: one cut of its roster, how it ended and who ended it. */
export interface ReleaseCutView {
	/** 1-based, in the order the attempts were cut. */
	n: number;
	runId: string;
	/** The version this attempt wore; an attempt cut before ADR 0011 may wear another than the release. */
	version: string;
	cutAt: string;
	/** The person who cut it; null on an automatic cut, and where the cut ran no job to name one. */
	cutBy: ReleasePerson | null;
	/** `automatic` where Forge cut it unattended; `person` otherwise, every cut before ISS-1153 too. */
	cutAs: ReleaseCutAs;
	outcome: VersionStatus;
	endedAt: string | null;
	/** The finish refusal that ended it: its code, its text word for word, and what it means said by key (`releases.refused.*`). */
	refusal: { code: string | null; text: string; says: Said } | null;
	/** How it was aborted, as its run recorded it (`ReleaseAbortView`); null where it was neither aborted nor cancelled. */
	abort: ReleaseAbortView | null;
	/** Why it ended `failed`, as its close recorded it (`metadata.failure`): the condition's code, its sentence word for word, and the step the run stood at; null where no failed close recorded one (ISS-761). */
	failure: { code: string; detail: string; step: string | null } | null;
	/** The recorded act that settled it after it ended: who, when, why and the evidence they named; null where none did (ISS-761). */
	repair: ReleaseRepairView | null;
	/** Who ended it: the abort's or the finish's actor; null where Forge ended it itself or it is still open. */
	decidedBy: ReleasePerson | null;
	rule: ReleaseVersionRule;
	/** What outside Forge carries this attempt's version: `[]` where it was said nothing does, `null` where nobody said. */
	carried: ReleaseVersionCarrier[] | null;
	/** The issues this attempt was cut with (`metadata.issueIds`), in key order: its own roster, not the release's last. */
	roster: { key: string; title: string }[];
}

/** A person's recorded act settling an ended release to what happened (ISS-761): it shipped. */
export interface ReleaseRepairView {
	outcome: "shipped";
	by: ReleasePerson | null;
	at: string;
	reason: string;
	evidence: string;
	/** How the attempt read before the repair, kept beside it: its status and the failure it recorded. */
	was: { status: string; failureCode: string | null };
}

/** Where a version that did not ship went: the release that carried the same roster on. */
export interface ReleaseContinuation {
	version: string;
	shipped: boolean;
}

/**
 * The criteria a recorded landing shipped failing (REQ-45 BC-14): the work shipped and its issues
 * closed, and this is said whole on the record and its release, as the follow-up's evidence.
 */
export interface ReleaseShippedFailing {
	count: number;
	criteria: Array<{ issueId: string; issueKey: string; criterion: number }>;
	/** `Shipped with 2 failing criteria: ISS-5 c2, ISS-7 c1`. */
	sentence: string;
}

export interface ReleaseSummary
	extends Standing<ReleaseAttentionGroup, ReleaseWaitingKind> {
	key: string;
	version: string;
	runId: string | null;
	state: ReleaseState;
	current: boolean;
	/**
	 * The branch a recorded landing put it on, where that is not the branch production deploys from
	 * (state `landed`): production does not serve it. Null on every other release.
	 */
	landedOn: string | null;
	/** What a recorded landing shipped failing; null where nothing it carried failed. */
	shippedFailing: ReleaseShippedFailing | null;
	deployed: boolean;
	stateLabel: string | null;
	/** The release's name and its two-to-three-sentence summary, written when it was cut (REQ-40 BC-14); null until written, and on a draft nobody cut. */
	name: string | null;
	summary: string | null;
	issueCount: number;
	/**
	 * What the changes it carries do that cannot be undone, each as its release note says it
	 * (`ReleaseNotes.irreversible`): non-empty, its cut and approval are a person's (ISS-1058).
	 */
	irreversible: string[];
	requirements: string[];
	criteria: ReleaseCriteriaTotals;
	/** What was verified, in one level a reader states in words (JU-11). */
	verified: ReleaseVerified;
	contents: ReleaseContentGroup[];
	/** The person behind its latest act; null where nobody acted, or Forge cut it unattended. */
	owner: ReleasePerson | null;
	/** That act: `Cut`, `Cut automatically` (with no owner), `Asked for approval`, `Approved`, `Returned`. */
	ownerAct: string | null;
	/**
	 * `split`: the draft is refused for one reason only, RELEASE_ROSTER_OVERSIZE, and the viewer is
	 * an admin — the act that gate names, cutting `split.issueIds` as this release. `decide`: a request
	 * waits on the viewer's decision, or the viewer, a person holding releases.approve, may decide the
	 * draft of a project that declares no production, keyed on its version (ISS-869).
	 */
	can: { cut: boolean; decide: boolean; split: boolean };
	/**
	 * A person's standing decision on this draft, on a project that declares no production (ISS-869);
	 * null on every other release, and on a draft no listed approver decided for its roster.
	 */
	draftApproval: ReleaseDraftApprovalView | null;
	/** What a split cuts: the oldest RELEASE_ROSTER_LIMIT merged issues; `rest` stay at the gate. */
	split: ReleaseSplit | null;
	openedAt: string | null;
	releasedAt: string | null;
	at: string;
	/** How many attempts this release has been cut in; 0 on a draft nobody cut yet. */
	cutCount: number;
	/** Where this version's roster went on, when a later attempt wears another version; null otherwise. */
	continuedAs: ReleaseContinuation | null;
}

/**
 * How a release closed. `probed` (production's source probes), `deployment` (the commit production's
 * deployment record named) and `provider` (what a storefront provider served) are how releases
 * closed before 2026-11-01, kept as they were recorded; no release closes so since (ISS-851).
 * `recorded` is a release its agent recorded under the version it shipped (core
 * `release-batch/recorded.ts`; owner 2026-11-01, `release-is-the-agents-record`): the agent's record
 * IS the release, a complete state. `landed` is a
 * project that declares no production environment: its landing on the working branch is the
 * delivery, nothing was deployed, and no deploy is checked (core `release-batch/recorded-landing.ts`).
 */
export const RELEASE_VERIFICATIONS = [
	"probed",
	"deployment",
	"provider",
	"recorded",
	"landed",
] as const;
export type RecordedReleaseVerification =
	(typeof RELEASE_VERIFICATIONS)[number];

/** How this release is (or, before its run records it, will be) proved, and through which provider. */
export interface ReleaseVerifiedBy {
	kind: RecordedReleaseVerification;
	/** The production binding's provider as a person reads it (`Autoflow`), or `null` where none is bound. */
	provider: string | null;
}

/**
 * What a release verified, read off its criteria and how its run proves the deploy:
 * `criteria` every recorded criterion proven; `some_criteria` some recorded and not all proven;
 * `deploy_only` no criterion recorded and only the deploy checked; `none` neither. A reader is told
 * the level in words, so a deploy probe is never read as proof of the change (JU-11).
 */
export const RELEASE_VERIFIED_LEVELS = [
	"criteria",
	"some_criteria",
	"deploy_only",
	"none",
] as const;
export type ReleaseVerifiedLevel = (typeof RELEASE_VERIFIED_LEVELS)[number];

export interface ReleaseVerified {
	level: ReleaseVerifiedLevel;
	proven: number;
	total: number;
	/** How the run recorded the deploy proved; null on the draft and on a run that recorded none. */
	check: RecordedReleaseVerification | null;
	/**
	 * Where `check` is `provider`, the production binding's provider as a person reads it
	 * (`Autoflow`), so the sentence names who served it; null on any other check or where none is bound.
	 */
	provider: string | null;
	/**
	 * The testing environment `proven` was counted on (`delivery.judgedOn`, REQ-36 BC-18): a pass
	 * judged on the build it serves; null where a commit verdict at the release's build counts (BC-20).
	 */
	judgedOn: string | null;
}

/** The one rule for `ReleaseVerified.level`, so every surface states the same level. */
export function releaseVerifiedLevel(
	criteria: Pick<ReleaseCriteriaTotals, "proven" | "total">,
	check: RecordedReleaseVerification | null,
): ReleaseVerifiedLevel {
	if (criteria.total > 0) {
		return criteria.proven === criteria.total ? "criteria" : "some_criteria";
	}
	// A release its agent recorded, or a landing, ran no deploy check to stand in for the criteria.
	return check !== null && check !== "recorded" && check !== "landed"
		? "deploy_only"
		: "none";
}

export type ReleaseProduction =
	| {
			ok: true;
			name: string | null;
			url: string | null;
			serving: string | null;
	  }
	| { ok: false; reason: string };

/**
 * A landing recorded as the release of a project that declares no production environment before a
 * recorded landing took a version (core `release-batch/recorded-landing.ts`, 2026-10-26): no
 * version and no deploy, only the branch and commit its issues landed at. It claimed no number when
 * it was recorded and is given none after (ADR 0011); every landing since is a release on the list.
 */
export interface ReleaseLanding {
	runId: string;
	branch: string;
	commit: string;
	at: string;
	/** The issues it named, by key. */
	issues: string[];
	/** False where some issue it named would not close, so the record ended failed. */
	closedAll: boolean;
}

/**
 * A release run that ended and still claims issues waiting at the release gate, so no roster carries
 * them and the next cut would deploy their code unrecorded (core `release-batch/ended-claims.ts`,
 * ISS-961). `abort` is owed by an agent: the run recorded a deploy and no ship, so its claims stay
 * until its abort. `sweep` is a claim the pipeline sweep lets go within a minute.
 */
export interface ReleaseEndedRunHold {
	runId: string;
	version: string | null;
	/** How the run ended: `failed`, `cancelled` or `completed`. */
	runStatus: string;
	/** The issues it still claims, oldest merge first. */
	issues: { issueId: string; key: string }[];
	act: "abort" | "sweep";
	/** A release that shipped after this run was cut, which may already carry its roster's code: the abort's `shippedIn` where git says it does. */
	shippedIn: string | null;
	/** The run, its issues and the act that frees them, in one sentence. */
	sentence: string;
}

export interface ReleaseListResponse {
	releases: ReleaseSummary[];
	counts: Record<ReleaseAttentionGroup, number>;
	approvalRequired: boolean;
	production: ReleaseProduction;
	/** Landings recorded before versioning, newest first, on any project; versioned ones are `releases`. */
	landings: ReleaseLanding[];
	/** Every ended run still claiming issues at the gate, each with the act that frees them (ISS-961). */
	endedRunHolds: ReleaseEndedRunHold[];
}

/**
 * The version production serves and the release record wearing it, with the issues it shipped
 * (ISS-1189): what "which release is live, and what did it ship" is answered from. `record` is null
 * only where the list holds no release of that version.
 */
export interface LiveRelease {
	version: string;
	record: {
		name: string | null;
		state: ReleaseState;
		releasedAt: string | null;
		issues: { key: string; title: string; requirement: string | null }[];
	} | null;
}

/** What production serves, read off a release list; null where it serves no version Forge read. */
export function liveReleaseOf(
	list: Pick<ReleaseListResponse, "production" | "releases">,
): LiveRelease | null {
	if (!list.production.ok || list.production.serving === null) return null;
	const version = list.production.serving;
	const r = list.releases.find((x) => x.version === version);
	if (!r) return { version, record: null };
	return {
		version,
		record: {
			name: r.name,
			state: r.state,
			releasedAt: r.releasedAt,
			issues: r.contents.flatMap((g) =>
				g.issues.map((i) => ({
					key: i.key,
					title: i.title,
					requirement: g.requirement?.key ?? null,
				})),
			),
		},
	};
}

/** How many releases one shipped read may ask for: a page's few newest, never the list (ISS-1070). */
export const RELEASES_SHIPPED_MAX = 20;

/**
 * `GET /projects/:id/releases/shipped?limit=n`: the newest `limit` releases that shipped, newest
 * first, each summarised as the whole list summarises it. What a page showing the last few releases
 * reads (the Dashboard's Shipped group, a tour opening the newest release), where the whole list is
 * the Releases page's (ISS-1070).
 */
export interface ReleaseShippedResponse {
	releases: ReleaseSummary[];
}

export interface ReleaseIssueView {
	id: string;
	key: string;
	title: string;
	status: string;
	section: string | null;
	requirement: string | null;
	proof: ReleaseProof;
	criteria: ReleaseCriteriaTotals;
	waitingOn: WaitingOn<ReleaseWaitingKind>;
	/** The surfaces its landing touches, in `LANDING_SURFACES` order; empty where none is named. */
	surfaces: LandingSurface[];
	landing: IssueLandingReading;
	/** True where some of what its landing changed is named by no surface (core `landing-surfaces.ts:gapOf`). */
	unclassified: boolean;
	/** The change request that delivers it, where one is linked (REQ-63 BC-5). */
	changeRequest: ReleaseChangeRequest | null;
}

/**
 * What an issue's landing says it changed. `named`: the artifacts, with any changed paths the
 * project's surface map claims for none. `unclassified`: nothing structured names them — a prose
 * landing, a commit not read, a project declaring no surface map — with why, and the paths where
 * they were read.
 */
export type IssueLandingReading =
	| {
			kind: "named";
			artifacts: LandingArtifact[];
			unmappedPaths: string[];
			/** Why the commit's paths were not read, beside artifacts the row names of its own. */
			unread: string | null;
			source: LandingReadingSource;
	  }
	| {
			kind: "unclassified";
			why: string;
			paths: string[];
			/** Who read the paths shown, where any were read. */
			source: Exclude<LandingReadingSource, "mark"> | null;
	  };

/**
 * Who named what a landing changed: `mark` — the mark or a design approval named it; `host` — the
 * source host's record of the observed commit; `box` — a box read the commit's paths from its own
 * checkout and sent them with the mark, which is the box's reading, not a merge Forge observed.
 */
type LandingReadingSource = "mark" | "host" | "box";

interface ReleaseChangeArtifact {
	ref: string;
	change: ArtifactChange;
	/** The issue keys whose landings name it. */
	issues: string[];
	/** The issue whose own release ships it, where a mark says it is carried; null where this release ships it. */
	carriedBy: string | null;
}

export interface ReleaseSurfaceChanges {
	surface: LandingSurface;
	/** How many distinct artifacts it names. */
	count: number;
	/** True for `design`: a design revision deploys nothing. */
	shipsNothing: boolean;
	issues: string[];
	artifacts: ReleaseChangeArtifact[];
}

const RELEASE_CHANGE_RISKS = [
	"data_removed",
	"data_changed",
	"api_removed",
] as const;
type ReleaseChangeRisk = (typeof RELEASE_CHANGE_RISKS)[number];

export interface ReleaseChangeRiskView {
	risk: ReleaseChangeRisk;
	surface: LandingSurface;
	ref: string;
	issues: string[];
	sentence: string;
	/** `sentence` as said (`said.ts`). */
	says: { sentence: Said };
}

/** "What changes": per surface, what the release's landings name, and what the data flags. */
export interface ReleaseChanges {
	surfaces: ReleaseSurfaceChanges[];
	risks: ReleaseChangeRiskView[];
	/**
	 * Issues whose landing leaves something unnamed — all of it, or paths no surface claims — with why.
	 * `key` is null for paths a release's commit range changed that no rule claims and no issue names.
	 */
	unclassified: { key: string | null; why: string; paths: string[] }[];
	/** Issues whose paths a box read from its checkout rather than Forge observing the merge. */
	boxRead: string[];
	/** True where every classified artifact ships nothing and nothing is unclassified. */
	shipsNothing: boolean;
}

export interface ReleaseRequirementView {
	key: string;
	title: string;
	state: RequirementState;
	completes: boolean;
	advances: { code: string; verdict: BcVerdict }[];
	remaining: { issues: string[]; criteria: string[] };
	/** The requirement's own criteria counted from its coverage, so a bar reads passed out of the total. */
	coverage: CriteriaCoverage;
}

export interface ReleaseCriterionView {
	n: number;
	statement: string;
	standing: CriterionStanding;
	bc: string | null;
	identity: string | null;
	reason: string | null;
	judgedAt: string | null;
	judgedBy: "human" | "agent" | null;
	/** Whether the release counts it proven, by the verified rule (contracts `verified-rule.ts:verifiedOf`). */
	proven: boolean;
	/** Where its pass or short does not count as proven, why; null otherwise. */
	unverified: string | null;
	/** Where it stands `accepted`, the owner's decision its commit pass names (REQ-36 BC-22); absent otherwise. */
	acceptedOn?: string;
	/** Where its issue recorded it judged after the release (ISS-1837, `judged-after-release`) and no verdict stands on it; absent otherwise. */
	afterRelease?: true;
	carried?: string;
}

export interface ReleaseIssueCriteria {
	key: string;
	title: string;
	criteria: ReleaseCriterionView[];
}

export interface ReleaseNoteEntry {
	key: string;
	/** The issue's title, so a reader names the change by it and not by the bare key. */
	title: string;
	/** The note's short title a reader scans (REQ-40 BC-6); null on a note written before titles, whose `userFacing` is shown whole instead. */
	heading: string | null;
	userFacing: string;
	technical: string | null;
	/** What an admin must do before this change goes out, as its note says (REQ-40 BC-7). */
	adminSteps: string[];
}

export interface ReleaseNoteAttentionView {
	key: string;
	title: string;
	notInLanguage: boolean;
	references: string[];
}

export interface ReleaseNoteSection {
	section: string;
	entries: ReleaseNoteEntry[];
}

/** Who owes the act that clears a gate: the project's master where the remedy is an act on the
 *  issues it names, a project admin where it is the project's own configuration or boxes, and the
 *  release gate itself where nothing but time or a retry clears it. */
const RELEASE_GATE_OWNERS = ["agent", "person", "system"] as const;
type ReleaseGateOwnerKind = (typeof RELEASE_GATE_OWNERS)[number];

export interface ReleaseGateOwner {
	kind: ReleaseGateOwnerKind;
	/** Sentence-case: "Master", "A project admin", "Release gate". */
	who: string;
	/** Lower-case after the name: "write the release note on ISS-6, ISS-11". */
	act: string;
	/** What doing the act changes, where the act's own words leave that open. */
	effect?: string;
	/** `who`, `act` and `effect` as said (`said.ts`). */
	says: { who: Said; act: Said; effect?: Said };
}

export interface ReleaseGateView {
	code: string;
	kind: "blocker" | "warning";
	title: string;
	sentence: string;
	detail: string;
	issues: string[];
	owner: ReleaseGateOwner;
	/** `title` and `sentence` as said (`said.ts`). */
	says: { title: Said; sentence: Said };
}

export interface ReleaseApprovalView {
	id: string;
	requestedBy: ReleasePerson;
	requestedAt: string;
	/** `environment` is null on a change-request release, whose evidence is its change requests' heads (REQ-63). */
	evidence: { environment: string | null; commit: string; reading: string };
	note: string | null;
	decision: "approved" | "returned" | null;
	decidedBy: ReleasePerson | null;
	decidedAt: string | null;
	reason: string | null;
	/**
	 * The unproven criteria the approver carried past the release approval checklist by name, each at
	 * its standing when decided and with the approver's why (ISS-914). Empty where nothing was carried.
	 * A carried criterion stays owed after the release: nothing marks it proven.
	 */
	carried: ReleaseCarriedCriterion[];
}

export interface ReleasePendingApproval {
	approvalId: string;
	decide: string;
}

/** One criterion an approval carried unproven (ISS-914): the issue, its criterion, why it was not proven, the approver's why. */
export interface ReleaseCarriedCriterion {
	issue: string;
	n: number;
	standing: string;
	why: string;
}

/** The longest `why` a carry takes, in characters. */
export const RELEASE_CARRY_WHY_MAX = 1000;

/**
 * A person's decision on a drafted release, keyed on its version, on a project that declares no
 * production and so cuts no run to ask approval on (ISS-869). It stands for the roster it was given
 * on: a draft whose roster changed since reads no decision. It rests on no reading and names no commit.
 */
export interface ReleaseDraftApprovalView {
	id: string;
	version: string;
	decision: "approved" | "returned";
	decidedBy: ReleasePerson;
	decidedAt: string;
	reason: string | null;
}

/** Who owes the act that clears a release hold. */
export const RELEASE_HOLD_OWERS = ["agent", "human"] as const;
export type ReleaseHoldOwer = (typeof RELEASE_HOLD_OWERS)[number];

/** Why the automatic release is not taking an issue at its gate, as the sweep last decided it. */
export interface ReleaseHoldView {
	code: string;
	reason: string;
	owes: ReleaseHoldOwer;
	waitingFor: string;
	heldAt: string;
}

/** `deploy`: a production deploy a release run dispatched (`release-coolify.ts`); `verify`: a recorded release's reading (`recorded.ts`). */
export const RELEASE_ATTEMPT_STAGES = ["deploy", "verify"] as const;
export type ReleaseAttemptStage = (typeof RELEASE_ATTEMPT_STAGES)[number];

export interface ReleaseAttemptView {
	id: string;
	stage: ReleaseAttemptStage;
	verdict: "ok" | "failed" | "recorded" | null;
	health: "up" | "down" | null;
	commit: string | null;
	providerRef: string | null;
	identity: string | null;
	readings: string[];
	verdictReason: string | null;
	account: string | null;
	startedAt: string;
	settledAt: string | null;
}

/**
 * One feedback item the release's issues carry: who reported it and whether the release told them.
 * `on_ship` until the release ships; then `told` off the notice, or `not_told` (an agent has no bell,
 * the reporter turned it off, or the notice never went).
 */
export interface ReleaseFeedbackView {
	key: string;
	title: string;
	reporter: string;
	agency: "human" | "agent";
	/** `before_notices`: it shipped before this project's first release notice, so none was owed. */
	told: "on_ship" | "told" | "not_told" | "before_notices";
	toldAt: string | null;
}

/** Why a release carries no tag of its own on the source host (REQ-63 BC-14). */
export const RELEASE_TAG_CODES = [
	/** The tag's name already stands on another commit; Forge never moves it. */
	"RELEASE_TAG_CONFLICT",
	/** The project has no source host binding Forge can tag through. */
	"RELEASE_TAG_NO_SOURCE_HOST",
	/** The release names no whole commit to tag. */
	"RELEASE_TAG_NO_COMMIT",
	/** The host failed the read or the write. */
	"RELEASE_TAG_HOST_FAILED",
] as const;
export type ReleaseTagCode = (typeof RELEASE_TAG_CODES)[number];

/**
 * The tag a release puts on the commit its version names, on the source host (REQ-63 BC-13..15),
 * before anything is deployed from it: `owed` from the moment that commit is known until the host
 * answers, then `tagged` where the host holds `name` on `commit` (`created` says Forge made it),
 * `refused` where the name stands on another commit (`on`), `untagged` where it could not be asked.
 * A release that ends without shipping keeps its tag.
 */
export interface ReleaseTag {
	state: "owed" | "tagged" | "refused" | "untagged";
	/** `v<version>`. */
	name: string;
	/** The commit the tag is owed on, whole; null where the release names none. */
	commit: string | null;
	created: boolean;
	/** On a conflict, the commit the host's tag names. */
	on: string | null;
	code: ReleaseTagCode | null;
	reason: string | null;
	at: string;
	backfill?: { by: ReleasePerson | null; at: string } | null;
}

/** The tag's name for a release version: `v<version>`, a version already written `v1.2` kept as it is. */
export function releaseTagName(version: string): string {
	return /^v\d/.test(version) ? version : `v${version}`;
}

/**
 * A shipped-in correction that touched this release (ISS-846): `out` where a wrong record had named
 * it and the issue moved to `to`, `in` where the issue moved onto it from `from`. The record that
 * named the old release is kept on it, superseded; this is that record and why it changed.
 */
export interface ReleaseShippedInCorrection {
	direction: "in" | "out";
	key: string;
	title: string;
	from: string;
	to: string;
	by: ReleasePerson;
	at: string;
	reason: string;
	evidence: string;
}

/** An issue a release could not close, and the refusal that kept it at the gate. */
export interface ReleaseHeldIssue {
	key: string;
	title: string;
	/** The refusal's code (`CLOSE_LIVE_CRITERION_UNMET`); null where the failure was no refusal. */
	code: string | null;
	reason: string;
}

export interface ReleaseJobWaitView {
	box: string;
	inUse: number;
	max: number | null;
	position: number;
	queued: number;
}

export type ReleaseJobView =
	| { state: "none" }
	| {
			state: "queued" | "working" | "held" | "ended";
			jobId: string;
			status: string;
			sessionId: string | null;
			since: string;
			wait?: ReleaseJobWaitView;
	  };

export interface ReleaseDetail extends ReleaseSummary {
	releaseJob?: ReleaseJobView;
	/** Every shipped-in correction moving an issue onto or off this release, oldest first (ISS-846). */
	corrections: ReleaseShippedInCorrection[];
	/** The feedback this release answers, by key: what the people who asked are waiting to hear. */
	feedbackAnswered: ReleaseFeedbackView[];
	/** `feedbackAnswered` counted by whether each reporter was told. */
	feedbackToldCounts: Record<ReleaseFeedbackView["told"], number>;
	issues: ReleaseIssueView[];
	/**
	 * The issues this release's cut claimed and could not close, each left at `awaiting_release` under
	 * the refusal that kept it (the run's `rosterRefused`): its code and reason. Empty where none.
	 */
	held?: ReleaseHeldIssue[];
	requirementsCompleted: ReleaseRequirementView[];
	issueCriteria: ReleaseIssueCriteria[];
	changes: ReleaseChanges;
	notes: {
		sections: ReleaseNoteSection[];
		/** Issues whose landing touched only a design: approved designs, which users do not get as a change. */
		designs: ReleaseNoteEntry[];
		withoutNotes: { key: string; title: string }[];
		/** Issues whose note says nobody using the product sees them (`Skip`): counted apart (REQ-40 BC-16). */
		skipped: ReleaseNoteEntry[];
		/**
		 * Issues reopened after this release claimed them: their note and landing now say a later
		 * round, which this release did not ship, so neither is read as this release's.
		 */
		reworked: { key: string; title: string }[];
		/** The language the project's notes are written in (BCP-47). */
		language: string;
		/** Notes whose user-facing line is not in `language` or carries an engineer's reference. A reader aid, not a gate. */
		attention: ReleaseNoteAttentionView[];
	};
	gates: ReleaseGateView[];
	approval: ReleaseApprovalView | null;
	approvals: ReleaseApprovalView[];
	pendingApproval: ReleasePendingApproval | null;
	approvers: ReleasePerson[];
	approvalRequired: boolean;
	/**
	 * Where gate `release_approval` advised an approval and a production act went ahead with no
	 * person's (`metadata.unapproved`, REQ-79 r6): when the first such act was recorded. Null elsewhere.
	 */
	unapproved: { at: string } | null;
	/**
	 * The production acts (`deploy`, `verify`) the ledger recorded for this release's own run, not its
	 * attempts: a deploy that waited on a person's confirm records none. Each cut, aborted ones
	 * included, is in `cuts`.
	 */
	attempts: ReleaseAttemptView[];
	/**
	 * The run's own account of this release in its words (ISS-1334): the `note` its finish carried,
	 * else the account its record took; null where it gave none. Absent on a reply before ISS-1334.
	 */
	account?: string | null;
	/** Every attempt at this release, first first (ADR 0011), each with how it ended. */
	cuts: ReleaseCutView[];
	production: { name: string | null; url: string | null } | null;
	/**
	 * Each production site and where it stands on this release (ISS-1077), the environment's own first:
	 * read off the release's own record and its run's deploys. Empty on a release no site record
	 * covers: one that ended before sites were recorded, or a project that deploys through no binding.
	 */
	sites: ReleaseSiteView[];
	/** Every correction of its site record, oldest first, beside the original record (ISS-2276 c17). */
	siteCorrections?: ReleaseSiteCorrectionView[];
	/**
	 * The project releases by merging its change requests and its owner deploys (`release.changeRequests`):
	 * the release ends at its last merge, and names no production of its own (REQ-71 BC-6).
	 */
	ownerDeploys: boolean;
	/** The promotion change request this release is, on a project releasing through one (REQ-63 BC-10); null elsewhere. */
	promotion: ReleasePromotion | null;
	/** `null` where the run recorded no verification and the project declares no way to prove one. */
	verifiedBy: ReleaseVerifiedBy | null;
	head: string | null;
	/** Its tag on the source host; null until the commit its version names is known, and on a release before releases were tagged. */
	tag: ReleaseTag | null;
	cleanup?: ReleaseCleanupCarried | null;
}

export interface ReleaseCleanupCarried {
	run: string;
	branch: string;
	head: string;
	landings:
		| {
				state: "read";
				since: string;
				commits: { sha: string; subject: string }[];
		  }
		| { state: "unread"; why: string };
}

/**
 * Where one production site stands on a release (ISS-1077): `shipped` where the release's own record
 * names it serving `serves`; `deploying` while the deploy this run sent is unsettled; `deployed` where
 * it settled and no record names it yet; `awaiting_confirm` while it waits on a person's confirm;
 * `failed` where the deploy this run sent failed; `not_reached` where this run sent it nothing.
 */
export const RELEASE_SITE_STATES = [
	"shipped",
	"deploying",
	"deployed",
	"awaiting_confirm",
	"failed",
	"not_reached",
] as const;
export type ReleaseSiteState = (typeof RELEASE_SITE_STATES)[number];

export const RELEASE_SITE_STATE_TONES: Record<
	ReleaseSiteState,
	IssueStatusTone
> = {
	shipped: "ready",
	deploying: "run",
	deployed: "run",
	awaiting_confirm: "you",
	failed: "err",
	not_reached: "err",
};

export interface ReleaseSiteView {
	/** The site's name: the production environment's own for its own deployment. */
	name: string;
	state: ReleaseSiteState;
	/** The version or commit the release's own record names it serving; null until it is recorded shipped. */
	serves: string | null;
	/** The site's declared origin, or null where it declares none. */
	url: string | null;
	/** Where a correction says this site of a shipped release never went live, that correction (ISS-2276 c16); the record's `serves` stays readable beside it. */
	missing?: ReleaseSiteCorrectionView | null;
}

/** One correction of a shipped release's site record (ISS-2276 c16-c18): never live, or live since. */
export interface ReleaseSiteCorrectionView {
	site: string;
	/** false: the site never went live; true: evidence that it now serves the release. */
	live: boolean;
	reason: string | null;
	evidence: string;
	/** Who a missing site waits on, as the correction named it; null where it named nobody. */
	waitsOn: string | null;
	/** The roster issues the missing site alone delivered, which stop reading live. */
	issueIds: string[];
	/** The account that recorded it, and when. */
	by: string;
	at: string;
}

export interface ReleaseResponse {
	release: ReleaseDetail;
}

/** Every reason a release will not start, in the order the doors refuse in (ISS-1127). */
/** What an issue with no release note is told to do before it can ship. */
export const RELEASE_RECORD_REMEDY =
	"Set `releaseNotes` first: `{ section, userFacing }` with the one plain-language line a " +
	"user would read, or `{ section: 'Skip', userFacing: '-' }` when the change has no " +
	"user-facing half.";

export const RELEASE_BLOCKER_CODES = [
	"NO_RELEASE_GATE",
	"RELEASE_TARGET_UNDECLARED",
	"CLAIM_CONFLICT",
	"RELEASE_ROSTER_EMPTY",
	"RELEASE_ROSTER_OVERSIZE",
	"RELEASE_RECORD_MISSING",
	"RELEASE_WORK_UNMERGED",
	"RELEASE_PROBES_UNREADABLE",
	"RELEASE_POOL_EMPTY",
	"NO_RUNNER_ONLINE",
	"BATCH_IN_FLIGHT",
	"RELEASE_VERSION_UNDECIDED",
	"RELEASE_CRITERIA_UNEARNED",
	"RELEASE_RUNTIME_UNROUTED",
	"RELEASE_CHECK_UNEVALUATED",
	/** A change-request release whose roster issue has no open change request linked to it (REQ-63). */
	"RELEASE_CHANGE_REQUEST_MISSING",
	/** A change-request release whose change request delivers an issue the roster does not hold. */
	"RELEASE_CHANGE_REQUEST_CARRIES_UNRELEASED",
	/** A change-request project's landing recorded by hand, which would skip its approval and merges. */
	"RELEASE_THROUGH_CHANGE_REQUESTS",
	/** Production is deployed outside Forge by the door it names: nothing is cut, and a release is the record of that deploy (ISS-851). */
	"RELEASE_DEPLOYED_OUTSIDE",
	/** A promotion release with no change request across its promotion that is open, or merged and not yet released (REQ-63 BC-9). */
	"RELEASE_PROMOTION_MISSING",
	/** A promotion project's roster issue landed outside git, which no promotion ships: its holder closes it met in scope (ISS-2276 c1, c2). */
	"RELEASE_OUTSIDE_GIT_CLOSE_OWED",
	/** A roster issue marked merged after a shipped release was cut that may hold it: its agent records which release shipped it (ISS-774). */
	"RELEASE_SHIPPED_IN_OWED",
	/** The project's declared validation gate check is red at the commit the release would put on production (REQ-71 BC-9). */
	"RELEASE_GATE_CHECK_RED",
	/** The check is queued or running, or has not yet reported on a young commit: the release waits for it. */
	"RELEASE_GATE_CHECK_PENDING",
	/** No run of the check exists past the report window: a person owes the check or the declaration. */
	"RELEASE_GATE_CHECK_SILENT",
	/** The host would not say what the check reads: refused, never read as a pass. */
	"RELEASE_GATE_CHECK_UNREAD",
	/** An issue at the gate still claimed by a release run that ended: its abort is owed, or the sweep lets it go, before a cut deploys its code (ISS-961). */
	"RELEASE_HELD_BY_ENDED_RUN",
] as const;
export type ReleaseBlockerCode = (typeof RELEASE_BLOCKER_CODES)[number];

const RELEASE_APPROVAL_REFUSAL_CODES = [
	"RELEASE_APPROVAL_SHAPE",
	"RELEASE_APPROVAL_PENDING",
	"RELEASE_APPROVAL_NOT_PENDING",
	"RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT",
	"RELEASE_APPROVAL_PATH_UNREADABLE",
	"RELEASE_RUN_CONCLUDED",
	"RELEASE_DECISION_UNKNOWN",
	"RELEASE_RETURN_WITHOUT_REASON",
	"RELEASE_AWAITING_APPROVAL",
	"RELEASE_APPROVAL_RETURNED",
	"RELEASE_APPROVAL_REQUIRED",
	"RELEASE_DEPLOY_HEAD_MOVED",
	"RELEASE_DEPLOY_HEAD_UNKNOWN",
	"RELEASE_APPROVAL_COMMIT_NOT_HEAD",
	/** An agent's abort of a release run parked on its undecided approval: only the decision or a person ends it (ISS-1253). */
	"RELEASE_ABORT_AWAITS_APPROVAL",
	"RELEASE_VERSION_SHAPE",
	/** A draft's approval asked where a draft is not what is approved: production is declared, or a run is cut (ISS-869). */
	"RELEASE_DRAFT_NOT_APPROVABLE",
	/** An approval carrying a criterion the release already proves at the request's commit (ISS-914). */
	"RELEASE_CARRY_PROVEN",
	/** An approval carrying an issue or criterion the release does not hold (ISS-914). */
	"RELEASE_CARRY_UNKNOWN",
] as const;
/** Every code a release door refuses with, in the one refusal envelope; `RELEASE_REFUSED` when several differ. */
export const RELEASE_REFUSAL_CODES = [
	"RELEASE_REFUSED",
	...CHECKLIST_REFUSAL_CODES,
	...RELEASE_BLOCKER_CODES,
	...RELEASE_APPROVAL_REFUSAL_CODES,
	"RELEASE_ISSUES_UNNAMED",
	"RELEASE_CLEANUP_RUN_UNKNOWN",
	"RELEASE_CLEANUP_UNREPORTED",
	"RELEASE_CLEANUP_NOTHING_NEW",
	"RELEASE_CLEANUP_UNNAMED",
	"CONTRACT_PROVIDER_NOT_LIVE",
	"RELEASE_VERDICT_NOT_YOURS",
	/** Under release mode `none`, a project whose source names no branch for work to land on. */
	"RELEASE_LANDING_NO_BRANCH",
	/** A record naming a landing's `branch` on a project with production, whose record is its version. */
	"RELEASE_RECORD_BRANCH_UNUSED",
	/** A landing record's commit does not contain an issue's recorded merge mark (ISS-1827). */
	"RELEASE_RECORD_COMMIT_LACKS_MARK",
	/** A landing record's commit does not contain the landing an earlier record gave an issue (ISS-1827). */
	"RELEASE_RECORD_COMMIT_LACKS_LANDING",
	/** Whether a landing record's commit contains an issue's mark or landing could not be read (ISS-1827). */
	"RELEASE_RECORD_ANCESTRY_UNREAD",
	/** A record naming a version another release of the project already wears (ISS-851). */
	"RELEASE_RECORD_VERSION_TAKEN",
	/** A promotion release's record naming a version other than the one its cut wears (ISS-851). */
	"RELEASE_RECORD_VERSION_MISMATCH",
	...RELEASE_TAG_CODES,
	/** A release tag asked of a project whose production Forge deploys, or that has none: its own door tags (ISS-1986). */
	"RELEASE_TAG_NOT_DEPLOYED_OUTSIDE",
	/** A release tag for a version another release of the project already wears (ISS-1986). */
	"RELEASE_TAG_VERSION_WORN",
	/** A release tag for a version not above the highest the project has claimed (ISS-1986). */
	"RELEASE_TAG_VERSION_BEHIND",
	/** A release tag asked for a commit that is not a whole 40-character sha (ISS-1986). */
	"RELEASE_TAG_COMMIT_SHAPE",
	/** A release tag asked for a commit that is not on the branch the deploy builds from (ISS-1986). */
	"RELEASE_TAG_COMMIT_NOT_LANDED",
	"RELEASE_TAG_NOT_SHIPPED",
	"RELEASE_TAG_COMMIT_NOT_RECORDED",
	"RELEASE_TAG_COMMIT_UNKNOWN",
	/** A cut naming a version another release of the project already wears (ISS-1034). */
	"RELEASE_CUT_VERSION_TAKEN",
	/** A cut naming a version not above the highest the project has claimed: a version never goes backwards (ISS-1034). */
	"RELEASE_CUT_VERSION_BEHIND",
	/** A promotion release cut without `promotion.request`, the change request the agent says carries its roster. */
	"RELEASE_PROMOTION_REQUEST_UNNAMED",
	/** A promotion release cut naming a request number the projection does not hold across the declared promotion. */
	"RELEASE_PROMOTION_REQUEST_UNKNOWN",
	/** A promotion release recorded deployed before its promotion change request merged (REQ-63 BC-12). */
	"RELEASE_PROMOTION_UNMERGED",
	/** A promotion release's record naming issues other than the roster the release carries. */
	"RELEASE_PROMOTION_ROSTER",
	/** A repair naming a version no release of the project wears (ISS-761). */
	"RELEASE_REPAIR_UNKNOWN",
	/** A repair of a release that does not read `failed`: shipped, aborted by a person, or still open (ISS-761). */
	"RELEASE_REPAIR_NOT_FAILED",
	/** A repair whose body is not `{ outcome: "shipped", reason, evidence }` (ISS-761). */
	"RELEASE_REPAIR_SHAPE",
	/** A release-record against a shipped release naming an issue that is not its residue (ISS-928). */
	"RELEASE_RESIDUE_NOT_HELD",
	"RELEASE_BATCH_ABORTED",
	"RELEASE_FINISH_IN_FLIGHT",
	"RELEASE_FINISHED_FOR_OTHER_COMMIT",
	"RELEASE_FINISH_STANDS",
	"RELEASE_NOT_DEPLOYED",
	"RELEASE_CLAIM_LOST",
	"RELEASE_FINISH_LEASE_LOST",
	"RELEASE_VERSION_MISSING",
	"RELEASE_VERSION_CONFLICT",
	"RELEASE_VERSION_EXHAUSTED",
	"RELEASE_VERSION_LINE_BEHIND",
	"RELEASE_RUN_HOLDING",
	"RELEASE_RUN_NOT_OPEN",
	"RELEASE_NOTHING_RECORDED",
	/** A shipped-in record for an issue not waiting unclaimed at the release gate with a merged mark (ISS-774). */
	"RELEASE_SHIPPED_IN_NOT_WAITING",
	/** A shipped-in record naming a version no release of this project shipped. */
	"RELEASE_SHIPPED_IN_UNKNOWN",
	/** A shipped-in record naming a release cut before the issue landed, which cannot hold it (ISS-759). */
	"RELEASE_SHIPPED_IN_BEFORE_LANDING",
	"RELEASE_SHIPPED_IN_NOT_HELD",
	"RELEASE_SHIPPED_IN_CLOSE_REFUSED",
	/** A filing's shipped-in record naming a release whose commit does not contain the merge it was filed for (ISS-774). */
	"RELEASE_SHIPPED_IN_NOT_CONTAINED",
	/** A filing's shipped-in record whose containment the repository could not answer, so nothing is recorded. */
	"RELEASE_SHIPPED_IN_UNVERIFIED",
	/** A shipped-in correction on an issue no shipped-in record closed: it takes the record without `corrects` (ISS-846). */
	"RELEASE_SHIPPED_IN_NOT_CORRECTABLE",
	/** A shipped-in correction whose `corrects` is not the version the issue ships in now (ISS-846). */
	"RELEASE_SHIPPED_IN_CORRECTS_MISMATCH",
	/** A shipped-in correction naming the version the issue already ships in (ISS-846). */
	"RELEASE_SHIPPED_IN_CORRECTION_SAME",
	/** A shipped-in correction naming no release (`version: null`) (ISS-846). */
	"RELEASE_SHIPPED_IN_CORRECTION_NONE",
	/** A shipped-in correction with no `reason` (ISS-846). */
	"RELEASE_SHIPPED_IN_REASON_MISSING",
	/** A shipped-in record carrying `reason` without `corrects` (ISS-846). */
	"RELEASE_SHIPPED_IN_REASON_UNUSED",
	"RELEASE_ALL_DESIGN_ONLY",
	"RELEASE_CARRIED_CONTRADICTS",
	"RELEASE_CARRIED_SHAPE",
	"RELEASE_CARRIED_RUN_OPEN",
	"RELEASE_CARRIED_SHIPPED",
	/** A range report for a release that has no release shipped before it to start from. */
	"RELEASE_RANGE_NO_BASE",
	/** A range report starting anywhere but the commit the release shipped before it served. */
	"RELEASE_RANGE_BASE_MOVED",
	/** A cut whose head production builds is already tagged by the release before it, so no run is started for it (ISS-1616). */
	"RELEASE_HEAD_ALREADY_TAGGED",
	/** A cut whose head production builds is the commit a shipped release already holds, so its named issues would be claimed into a draft with nothing to ship (ISS-1629). */
	"RELEASE_HEAD_ALREADY_SHIPPED",
	/** A range report that names a file the reader reads and does not send it. */
	"RELEASE_RANGE_FILE_MISSING",
	/** A range report that sends a file the reader does not read, or one its changes do not name. */
	"RELEASE_RANGE_FILE_UNREAD",
	/** A range report whose head carries the landing of a gate issue outside the release's roster (ISS-962). */
	"RELEASE_RANGE_OUTSIDE_ROSTER",
	"RELEASE_CUT_LEAVES_OUT_LANDED",
	/** A name or summary written for a version that is neither the drafted release nor one cut. */
	"RELEASE_VERSION_UNKNOWN",
	/** A change-request release's declared order that is not exactly its roster's change requests. */
	"RELEASE_CHANGE_REQUEST_ORDER",
	/** A shipped commit attached to a run that is no shipped release batch (ISS-1079). */
	"RELEASE_SHIPPED_COMMIT_NOT_SHIPPED",
	/** A shipped commit sent for a release holding a commit its finish named, which it does not descend from (ISS-1079). */
	"RELEASE_SHIPPED_COMMIT_HELD",
	/** A shipped commit sent for a release that already records that very commit (ISS-1079). */
	"RELEASE_SHIPPED_COMMIT_SAME",
	/** A shipped commit sent for a release whose commit a deploy observed or an agent attached, never replaced (ISS-1079). */
	"RELEASE_SHIPPED_COMMIT_SETTLED",
	/** A shipped commit that does not hold the landing of an issue the release carried (ISS-1079). */
	"RELEASE_SHIPPED_COMMIT_LACKS_LANDING",
	/** A shipped commit whose hold on the release's landings nothing could read (ISS-1079). */
	"RELEASE_SHIPPED_COMMIT_UNREAD",
	/** A release recorded while a production site it did not reach is not shipped: failed, parked on a confirm, or unnamed (ISS-1077). */
	"RELEASE_SITE_NOT_SHIPPED",
	/** A release record naming a site production does not declare, or one site twice (ISS-1077). */
	"RELEASE_SITE_UNDECLARED",
	/** A release act from an attempt a later attempt of the same release run superseded, naming the later one (ISS-1410). */
	"RELEASE_ATTEMPT_SUPERSEDED",
	/** A release act from an attempt that was cancelled, or whose cancel was requested, while it still acts on its run (ISS-1410). */
	"RELEASE_ATTEMPT_ENDED",
	/** A release act naming a job that is no attempt of the release run it acts on (ISS-1410). */
	"RELEASE_ATTEMPT_NOT_ON_RUN",
	"RELEASE_DEPLOY_JOB_HOLDS",
	/** A release act whose job header is no job id, or names no job (ISS-1410). */
	"RELEASE_ATTEMPT_UNKNOWN",
	/** A standing decision whose body is none of supersede, live, hold, lift or drop, or whose fields are malformed (ISS-1768, ISS-1318). */
	"RELEASE_STANDING_SHAPE",
	/** A standing decision naming a version no release of the project wears. */
	"RELEASE_STANDING_UNKNOWN",
	/** A standing decision other than `live` on a draft release: a draft has no cut and no run to carry a supersede, a hold or a lift (ISS-1864). */
	"RELEASE_STANDING_DRAFT",
	/** A supersede or live declaration of a release that does not read `landed`. */
	"RELEASE_STANDING_NOT_LANDED",
	/** A supersede or live declaration of a release already settled by one. */
	"RELEASE_STANDING_SETTLED",
	/** A supersede naming a release that is not later than the one it retires. */
	"RELEASE_SUPERSEDE_NOT_OLDER",
	/** A supersede naming a release that is not shipped, or that no release of the project wears. */
	"RELEASE_SUPERSEDE_NOT_SHIPPED",
	/** A live declaration on a project that declares no production environment. */
	"RELEASE_LIVE_NO_PRODUCTION",
	/** A record whose every issue is open and holds no criteria: it would close none and cut a version for nothing. */
	"RELEASE_RECORD_NO_CRITERIA",
	"RELEASE_RECORD_EMPTY",
	/** A hold on a release that waits on nobody: shipped, failed, aborted or settled. */
	"RELEASE_HOLD_NOTHING_OWED",
	/** A lift of a hold the release does not carry. */
	"RELEASE_HOLD_NONE",
	/** A draft drop naming an issue the draft does not list (ISS-2276 c8). */
	"RELEASE_DROP_NOT_ON_DRAFT",
	/** An approval whose evidence commit the source host does not hold: push it first (ISS-2276 c75). */
	"RELEASE_APPROVAL_COMMIT_NOT_ON_HOST",
	/** A site correction on a release not marked shipped (ISS-2276 c20). */
	"RELEASE_SITE_CORRECTION_NOT_SHIPPED",
	/** A site correction saying a site never went live with no reason (ISS-2276 c20). */
	"RELEASE_SITE_CORRECTION_REASON",
	/** A site correction naming no evidence (ISS-2276 c20). */
	"RELEASE_SITE_CORRECTION_EVIDENCE",
	/** A site restored live that no correction says is missing (ISS-2276 c18). */
	"RELEASE_SITE_NOT_MISSING",
	/** A site correction naming issues the release did not carry (ISS-2276 c19). */
	"RELEASE_SITE_CORRECTION_ISSUES",
	"RELEASE_DRAFT_HELD",
	/** A withdrawal of an approval request by someone who did not ask it. */
	"RELEASE_APPROVAL_WITHDRAW_NOT_REQUESTER",
] as const;
export type ReleaseRefusalCode = (typeof RELEASE_REFUSAL_CODES)[number];
export const RELEASE_REFUSAL_STATUSES = {
	RELEASE_CLAIM_LOST: 409,
	RELEASE_FINISH_LEASE_LOST: 409,
	RELEASE_FINISH_STANDS: 409,
	RELEASE_NOT_DEPLOYED: 409,
	RELEASE_VERSION_CONFLICT: 409,
	RELEASE_VERSION_UNDECIDED: 409,
	RELEASE_HELD_BY_ENDED_RUN: 409,
	RELEASE_CARRIED_RUN_OPEN: 409,
	RELEASE_CARRIED_SHIPPED: 409,
	CLAIM_CONFLICT: 409,
	RELEASE_RANGE_NO_BASE: 409,
	RELEASE_RANGE_BASE_MOVED: 409,
	RELEASE_HEAD_ALREADY_TAGGED: 409,
	RELEASE_TAG_CONFLICT: 409,
	RELEASE_TAG_VERSION_WORN: 409,
	RELEASE_TAG_VERSION_BEHIND: 409,
	RELEASE_HEAD_ALREADY_SHIPPED: 409,
	RELEASE_RANGE_OUTSIDE_ROSTER: 409,
	RELEASE_CUT_LEAVES_OUT_LANDED: 409,
	RELEASE_VERSION_UNKNOWN: 404,
	RELEASE_CARRY_PROVEN: 409,
	RELEASE_SHIPPED_COMMIT_NOT_SHIPPED: 409,
	RELEASE_SHIPPED_COMMIT_HELD: 409,
	RELEASE_SHIPPED_COMMIT_SAME: 409,
	RELEASE_SHIPPED_COMMIT_SETTLED: 409,
	RELEASE_SHIPPED_COMMIT_LACKS_LANDING: 409,
	RELEASE_SHIPPED_COMMIT_UNREAD: 409,
	RELEASE_SITE_NOT_SHIPPED: 409,
	RELEASE_ATTEMPT_SUPERSEDED: 409,
	RELEASE_ATTEMPT_ENDED: 409,
	RELEASE_ATTEMPT_NOT_ON_RUN: 409,
	RELEASE_DEPLOY_JOB_HOLDS: 409,
	RELEASE_STANDING_UNKNOWN: 404,
	RELEASE_STANDING_DRAFT: 409,
	RELEASE_STANDING_NOT_LANDED: 409,
	RELEASE_STANDING_SETTLED: 409,
	RELEASE_SUPERSEDE_NOT_OLDER: 409,
	RELEASE_SUPERSEDE_NOT_SHIPPED: 409,
	RELEASE_LIVE_NO_PRODUCTION: 409,
	RELEASE_RECORD_NO_CRITERIA: 409,
	RELEASE_RECORD_EMPTY: 409,
	RELEASE_HOLD_NOTHING_OWED: 409,
	RELEASE_HOLD_NONE: 409,
	RELEASE_DROP_NOT_ON_DRAFT: 409,
	RELEASE_APPROVAL_COMMIT_NOT_ON_HOST: 409,
	RELEASE_SITE_CORRECTION_NOT_SHIPPED: 409,
	RELEASE_SITE_CORRECTION_REASON: 400,
	RELEASE_SITE_CORRECTION_EVIDENCE: 400,
	RELEASE_SITE_NOT_MISSING: 409,
	RELEASE_SITE_CORRECTION_ISSUES: 409,
	RELEASE_DRAFT_HELD: 409,
	RELEASE_APPROVAL_WITHDRAW_NOT_REQUESTER: 403,
} as const satisfies RefusalStatuses<ReleaseRefusalCode | ReleaseBlockerCode>;

/** What production serves, read when asked and never stored (core `release-batch/serving-reading.ts`). */
export interface ServedAt {
	readonly commit: string;
	readonly where: string;
}

/** One reading. `served` pairs each commit a probe or a Forge deployment answered with where it
 *  runs — a probe's url, a target's deployment — `unread` is a line per source answering none, and
 *  only a project with nothing to ask is an absence: `missing` says why, `route` what opens one. */
export type ServingReading =
	| {
			readonly kind: "serving";
			readonly served: readonly ServedAt[];
			readonly unread: readonly string[];
			readonly readAt: string;
	  }
	| {
			readonly kind: "undeclared";
			readonly missing: string;
			readonly route: string;
	  }
	| {
			readonly kind: "unreadable";
			readonly why: string;
			readonly hosts: readonly string[];
			readonly readAt: string;
	  };

export function servedCommits(serving: ServingReading): string[] {
	if (serving.kind !== "serving") return [];
	return [...new Set(serving.served.map((s) => s.commit))];
}

/** Whether a release waits on a person's approval: gate `release_approval` as the project's profile resolves it (REQ-76); under standard, `release.approval.required`. */
export function releaseApprovalRequired(
	document: GateSwitches | null | undefined,
): boolean {
	return projectGate(document, null, "release_approval").mode === "enforce";
}

/**
 * `release.changeRequests` of a project document (REQ-63 BC-1): its release is merging the
 * change requests its roster ships, in the order the cut declares, after an approval and with no
 * deploy. Read only beside `release.approval.required` and no production environment, which the
 * project document's rules require of it.
 */
export function releaseThroughChangeRequests(
	document:
		| { release?: { changeRequests?: boolean | undefined } | undefined }
		| null
		| undefined,
): boolean {
	return document?.release?.changeRequests === true;
}

/** Where a change request stands on its host, as the projection last read it. */
export const CHANGE_REQUEST_STATES = ["open", "closed", "merged"] as const;
export type ChangeRequestState = (typeof CHANGE_REQUEST_STATES)[number];

/**
 * The change request that delivers an issue (REQ-63 BC-4, BC-5): a GitHub pull request `#n` or a
 * GitLab merge request `!n`, linked to every issue its branch or description names.
 */
export interface ReleaseChangeRequest {
	/** As its host writes it: `!12` for a merge request, `#12` for a pull request. */
	label: string;
	number: number;
	title: string;
	url: string | null;
	state: ChangeRequestState;
	/** Its place in the release's declared merge order, 1-based; null outside a change-request release. */
	order: number | null;
}

/**
 * The change request a promotion release is (REQ-63 BC-10): the one across the declared promotion,
 * where it stands, the head it was cut at, and the roster it stands for. The roster is what the agent
 * stated at the cut (kept on the run), or on a draft the issues waiting; Forge reads no host ancestry.
 */
export interface ReleasePromotion {
	label: string;
	number: number;
	title: string;
	url: string | null;
	state: ChangeRequestState;
	/** The branch it merges from and the one production deploys from. */
	from: string;
	to: string;
	headSha: string;
	/** The commit its merge made, once merged. */
	mergeCommitSha: string | null;
	/** The roster the promotion stands for, by key: the agent's statement at the cut, or the waiting issues on a draft. */
	roster: string[];
}

/** How many issues one release batch carries at most. */
export const RELEASE_ROSTER_LIMIT = 50;

/** A release runtime path's own spelling, as a prefix that owns the files under it (ISS-1368). */
export function runtimePathPrefix(path: string): string {
	return path.endsWith("/") ? path : `${path}/`;
}
