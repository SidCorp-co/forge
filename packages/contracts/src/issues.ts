import { PROBE_REFUSAL_CODES } from "./criterion-probes.js";
import {
	DESIGN_CHECK_CODES,
	VERDICT_JUDGE_REFUSAL_CODES,
} from "./issue-design.js";
import type { RefusalStatuses } from "./refusal.js";
import { STOREFRONT_DRAFT_REFUSAL_CODES } from "./verdict-identity.js";

export type { ReleaseNotes, ReleaseNotesSection } from "./release-notes.js";

// Rule refusals an issue write answers in the refusal envelope (packages/contracts/src/refusal.ts).

export const CRITERIA_REFUSAL_CODES = [
	"CRITERIA_REFUSED",
	"CRITERIA_TEXT_UNPARSEABLE",
	"CRITERIA_LOCKED",
	/** A second add of criteria past the lock: the one add after landing is taken once per issue (ISS-1080). */
	"CRITERIA_LATE_ADD_SPENT",
	/** An add of criteria past the lock by anyone but the run holding the issue (ISS-1080). */
	"CRITERIA_LATE_ADD_NOT_HOLDER",
	"CRITERIA_INPUT_INVALID",
	"CRITERIA_TRACE_INVALID",
	"CRITERIA_TRACE_NOT_LEADING",
	"CRITERIA_TRACE_UNRESOLVED",
	"CRITERIA_TRACE_DROPPED",
	"CRITERIA_TRACE_DUPLICATE",
	/** A code sent to be added whose BC a live criterion of the issue already words: tie that line instead (ISS-1283). */
	"CRITERIA_TRACE_WORDED",
	/** A tie of a criterion that already traces a business criterion: its trace moves only by the whole-list write (ISS-1283). */
	"CRITERIA_TIE_TRACED",
	/** A person tying an issue to its requirement's criteria from the web: the agents' act (REQ-68 BC-6). */
	"CRITERIA_TRACE_ACT_FORBIDDEN",
	"CRITERIA_TRACE_LANDED",
	"CRITERIA_RENUMBER_AMBIGUOUS",
	/** A trace taking up a criterion that stands failed on the issue that delivered it, named (REQ-74 BC-3). */
	"CRITERION_FAILURE_OWNED",
	/** A single-criterion write naming no live criterion of the issue, with the ones it has. */
	"CRITERION_UNKNOWN",
	/** A wording correction that changes the criterion's trace, which only the whole-list write may. */
	"CRITERION_REWORD_TRACE",
	/** A criterion's short title over eight words (ISS-1131, `criterion-title.ts`). */
	"CRITERION_TITLE_TOO_LONG",
	/** A supersede on an issue not past its build (REQ-48 BC-18, ISS-1240): its criteria are still its own to rewrite. */
	"CRITERION_SUPERSEDE_NOT_LANDED",
	/** A supersede naming no issue of the project as the later one (ISS-1240). */
	"CRITERION_SUPERSEDE_BY_UNKNOWN",
	/** A supersede naming the issue itself as the later one (ISS-1240). */
	"CRITERION_SUPERSEDE_SELF",
	/** A supersede by a later issue that has not landed, so nothing has changed yet (ISS-1240). */
	"CRITERION_SUPERSEDE_BY_UNLANDED",
	"CRITERION_RETRACT_NOT_TRACED",
	"CRITERION_RETRACT_JUDGED",
] as const;
export type CriteriaRefusalCode = (typeof CRITERIA_REFUSAL_CODES)[number];

export interface CriteriaRenumberedWarning {
	code: "CRITERIA_RENUMBERED";
	path: "/criteria";
	detail: string;
	renumbered: Array<{ from: number; to: number }>;
}

export const VERDICT_REFUSAL_CODES = [
	"VERDICT_REFUSED",
	"VERDICT_VALUE_UNKNOWN",
	"VERDICT_SKIP_REASON_REQUIRED",
	"VERDICT_CLIP_REQUIRED",
	/** A pass, short or fail on a server-side criterion citing no file attached to the issue (REQ-36 BC-21). */
	"VERDICT_CAPTURE_REQUIRED",
	"VERDICT_IDENTITY_REQUIRED",
	"VERDICT_COMMIT_NOT_FULL",
	/** A commit verdict on an issue with a recorded merge, at a commit that neither holds the landing nor is one it descends from (ISS-981). */
	"VERDICT_COMMIT_OFF_LANDING",
	/** A commit verdict on an issue with a recorded merge, where whether its commit and the landing hold each other could not be read (ISS-981). */
	"VERDICT_COMMIT_UNPLACED",
	/** A commit verdict on an issue with a recorded merge, where the source host rejected the credential the tracker holds (HTTP 401 or 403), named with the status and repository (ISS-1757). */
	"VERDICT_COMMIT_CREDENTIAL_REFUSED",
	"VERDICT_RUNTIME_NOT_FULL",
	"VERDICT_RUNTIME_UNOBSERVED",
	/** A commit or runtime verdict at a shipped release's build carrying the issue, whose identity that release never counts (ISS-1355). */
	"VERDICT_IDENTITY_NOT_COUNTED",
	/** A skip where the criterion stands on a counted pass at the same build, which it would take away (ISS-1355). */
	"VERDICT_SKIP_OVER_PASS",
	/** A release that is no release version (ISS-900). */
	"VERDICT_RELEASE_SHAPE",
	/** A release on a project whose production reads the commit it serves, or has none (ISS-900). */
	"VERDICT_RELEASE_UNUSED",
	/** A release version the project recorded no shipped release under (ISS-900). */
	"VERDICT_RELEASE_UNKNOWN",
	"VERDICT_DESIGN_SHAPE",
	"VERDICT_CONTRACT_SHAPE",
	"VERDICT_CRITERION_UNKNOWN",
	"VERDICT_DESIGN_UNKNOWN",
	"VERDICT_DESIGN_UNAPPROVED",
	"VERDICT_CONTRACT_UNKNOWN",
	"VERDICT_SECRET",
	"VERDICT_RUN_UNKNOWN",
	/** A run of the calling box whose core session failed while it may still work there; it names the resume (ISS-2284 c29). */
	"VERDICT_RUN_FAILED",
	"VERDICT_SESSION_NOT_ADMITTED",
	/** A pass or short recorded by the run that built the issue, where gate `builder_verdict` is enforced (REQ-137 BC-4, ISS-1993). */
	"VERDICT_BY_BUILDER",
	/** An `acceptedOn` naming no standing decision record on this issue (REQ-36 BC-22, ISS-1223). */
	"VERDICT_ACCEPTANCE_NOT_DECISION",
	/** An `acceptedOn` on a verdict that is not a pass: only a pass is accepted on a decision. */
	"VERDICT_ACCEPTANCE_NOT_PASS",
	/** An `acceptedOn` on a verdict whose identity is not a commit: the proof accepted is a test run at one. */
	"VERDICT_ACCEPTANCE_NOT_COMMIT",
	/** A `releaseVisual` naming a file that is no attachment of this issue (ISS-1308). */
	"VERDICT_RELEASE_VISUAL_FOREIGN",
	/** A `releaseVisual` naming no frame, a file no release page shows, or marked on a verdict that is not a pass (ISS-1308). */
	"VERDICT_RELEASE_VISUAL_SHAPE",
	...VERDICT_JUDGE_REFUSAL_CODES,
	...STOREFRONT_DRAFT_REFUSAL_CODES,
	...PROBE_REFUSAL_CODES,
] as const;
export type VerdictRefusalCode = (typeof VERDICT_REFUSAL_CODES)[number];

export const ATTRIBUTE_REFUSAL_CODES = [
	"ATTRIBUTE_REFUSED",
	"UNREGISTERED_KEY",
	"WRONG_TYPE",
	"OBLIGATION_UNOWNED",
	"EMPTY_TEXT",
	"SOURCE_COMMENT_NOT_FOUND",
	"SOURCE_COMMENT_OFF_ISSUE",
] as const;
export type AttributeRefusalCode = (typeof ATTRIBUTE_REFUSAL_CODES)[number];

export const COMMIT_LANDING_REFUSAL_CODES = [
	"COMMIT_NOT_IN_REPOSITORY",
	"COMMIT_NOT_THIS_ISSUE",
	"COMMIT_NOT_LANDED",
	"COMMIT_UNVERIFIED",
] as const;
export type CommitLandingRefusalCode =
	(typeof COMMIT_LANDING_REFUSAL_CODES)[number];

export const MERGE_REFUSAL_CODES = [
	"MERGE_MARK_REFUSED",
	"UNMARK_REQUIRES_NOT_CLOSED",
	"MARK_ALREADY_STANDS",
	"ARTIFACTS_NOT_DESIGN",
	"ARTIFACT_CARRIER_UNKNOWN",
	"ARTIFACT_CARRIER_SELF",
	"ARTIFACT_CARRIER_SHIPPED",
	"ARTIFACT_CARRIER_DESIGN",
	"CHANGED_PATHS_NOT_THIS_SHAPE",
	"CHANGED_PATHS_UNMATCHED",
	"PROJECT_DOCUMENT_NOT_FOUND",
	"NO_PULL_REQUEST",
	"PROJECTION_EMPTY",
	"MERGE_REFUSED",
	"MERGE_REQUESTER_MISSING",
	"MERGE_RUN_NOT_FOUND",
	"MERGE_RUN_OF_ANOTHER_PROJECT",
	/** A merge naming a `runId` that has ended: nothing merges for a run that cannot deploy it (ISS-1349). */
	"MERGE_RUN_NOT_OPEN",
	/** A merge naming an open run that is not the release run the merge is admitted under (ISS-1349). */
	"MERGE_RUN_NOT_THE_RELEASE",
	"NO_BINDING",
	"MERGE_CHECK_MISSING",
	"MERGE_REVIEW_MISSING",
	/** A mark with no gate log ending `GATE_EXIT=0` at the landed commit (REQ-137 BC-5, ISS-1993). */
	"MERGE_GATE_LOG_MISSING",
	/** A mark while a live criterion of the issue holds no verdict (REQ-137 BC-5, ISS-1993). */
	"MERGE_VERDICT_MISSING",
	"PATTERN_ENTRY_MISSING",
	/** A landing changed a published contract's source file and no version holds that file (ISS-1419). */
	"CONTRACT_VERSION_UNRECORDED",
	/** The version holding a landing's contract file is still proposed, so not current (ISS-1419). */
	"CONTRACT_VERSION_UNDECIDED",
	/** A change request of a change-request release merged before the release is approved (REQ-63 BC-2). */
	"RELEASE_MERGE_NOT_APPROVED",
	/** A change request merged before one its release declares ahead of it (REQ-63 BC-2). */
	"RELEASE_MERGE_OUT_OF_ORDER",
	/** A change request on a change-request project merged outside any release (REQ-63 BC-2). */
	"RELEASE_MERGE_UNRELEASED",
	/** A change request on a promotion project whose target branch Forge cannot read, so whether it is a release step is unknown (REQ-63 BC-11). */
	"RELEASE_MERGE_TARGET_UNREAD",
	/** A change request whose head moved since its release was cut and accepted at another (REQ-71 BC-7). */
	"RELEASE_MERGE_HEAD_MOVED",
	/** A mark on a change-request project that names no host merge: only the host's merge of a change request lands there (REQ-71). */
	"MARK_NOT_A_HOST_MERGE",
	/** The host a change-request project's mark is checked against could not be read, so the mark is not taken unchecked (REQ-71). */
	"MARK_HOST_UNREACHABLE",
	/** A mark's `commit` that is not the whole 40-character sha, which is the only claim a release can place (REQ-71). */
	"COMMIT_NOT_WHOLE",
	/** A named adoption the project's interface or links are not built against (REQ-5 BC-18). */
	"ADOPTION_NOT_RECORDED",
	/** An adoption mark on an issue that carries code, or names a commit, paths or a landing beside it (REQ-5 BC-18). */
	"ADOPTION_BESIDE_CODE",
	/** An `adoption` artifact sent by hand: only `adoptions`, which Forge reads, stamps one (REQ-5 BC-17). */
	"ARTIFACTS_ADOPTION_BY_HAND",
	/** A merge correction on an issue that is not `closed`: there the ordinary unmark and mark serve (ISS-1027). */
	"CORRECTION_REQUIRES_CLOSED",
	/** A merge correction that says no reason for replacing a shipped issue's commit (ISS-1027). */
	"CORRECTION_REASON_MISSING",
	/** `adoptions` sent to an issue already marked merged on something else, which would drop them unwritten. */
	"ADOPTION_MARK_HELD",
	/** A mark's `landedAt` after now: a commit that has not landed is not marked (ISS-1226). */
	"MERGE_LANDED_AT_FUTURE",
	/** A mark naming its landing as both `landedAt` and `mergedAt`, its older spelling (ISS-1226). */
	"MERGE_LANDED_AT_TWICE",
	/** An unmark naming a landing time, which it does not use: it clears the mark, landing and all. */
	"UNMARK_TAKES_NO_LANDING",
	"UNMARK_REASON_MISSING",
	"MARK_TAKES_NO_REASON",
	"MARK_NOT_DESCENDANT",
	"MARK_DESCENT_UNREAD",
	"MARK_CRITERION_UNKNOWN",
	"UNMARK_TAKES_NO_CRITERIA",
	...COMMIT_LANDING_REFUSAL_CODES,
] as const;
export type MergeRefusalCode = (typeof MERGE_REFUSAL_CODES)[number];

export const ARCHIVE_REFUSAL_CODES = [
	"ARCHIVE_REFUSED",
	"ARCHIVE_KEY_UNKNOWN",
	"ARCHIVE_STATUS_NOT_TERMINAL",
	"ARCHIVE_ISSUE_NOT_TERMINAL",
	"ARCHIVE_EDGE_LOAD_BEARING",
] as const;
export type ArchiveRefusalCode = (typeof ARCHIVE_REFUSAL_CODES)[number];

export const ISSUE_ATTACHMENT_REFUSAL_CODES = [
	"ATTACHMENT_REFUSED",
	"MIME_NOT_ALLOWED",
	"FILE_TOO_LARGE",
	"EMPTY_FILE",
	"INVALID_NAME",
	"INVALID_BASE64",
	"PAYLOAD_TOO_LARGE",
	"ATTACHMENT_NAME_TAKEN",
	"UPLOAD_FAILED",
] as const;
export type IssueAttachmentRefusalCode =
	(typeof ISSUE_ATTACHMENT_REFUSAL_CODES)[number];

export const DEPENDENCY_REFUSAL_CODES = [
	"DEPENDENCY_REFUSED",
	"SELF_DEP",
	"CROSS_PROJECT",
	"CYCLE_DETECTED",
	"CYCLE_DEPTH_EXCEEDED",
	"ISSUE_ARCHIVED",
	"EDGE_MISMATCH",
] as const;
export type DependencyRefusalCode = (typeof DEPENDENCY_REFUSAL_CODES)[number];

export const LABEL_ATTACH_REFUSAL_CODES = [
	"LABELS_REFUSED",
	"INVALID_LABELS",
	"PRIMARY_NOT_MODULE",
	"MULTIPLE_PRIMARY",
] as const;
export type LabelAttachRefusalCode =
	(typeof LABEL_ATTACH_REFUSAL_CODES)[number];

export const ISSUE_CREATE_REFUSAL_CODES = [
	"ISSUE_CREATE_REFUSED",
	"INVALID_STATUS",
	"INVALID_DETECTOR_KEY",
	"RELEASE_NOTE_REFUSED",
	"CHAT_FILES_FEEDBACK_NOT_ISSUES",
	"FEATURE_ISSUE_NEEDS_REQUIREMENT",
	"ISSUE_REQUIREMENT_UNKNOWN",
] as const;
export type IssueCreateRefusalCode =
	(typeof ISSUE_CREATE_REFUSAL_CODES)[number];

/**
 * A chat door's credential is refused an issue whoever holds it where the project's gate
 * `chat_files_issue` is enforced: it files Feedback or a Requirement, and issues are born from those.
 * An agent's `feature` issue naming no requirement and no Feedback, or an unknown `requirement`, is refused (REQ-133 BC-8).
 */
export const ISSUE_CREATE_REFUSAL_STATUSES = {
	RELEASE_NOTE_REFUSED: 400,
	CHAT_FILES_FEEDBACK_NOT_ISSUES: 403,
	FEATURE_ISSUE_NEEDS_REQUIREMENT: 403,
	ISSUE_REQUIREMENT_UNKNOWN: 404,
} as const satisfies RefusalStatuses<IssueCreateRefusalCode>;

export const ISSUE_TAKE_REFUSAL_CODES = [
	"ISSUE_TAKE_REFUSED",
	"ISSUE_BLOCKED",
	"ISSUE_LEASE_HELD",
	"ISSUE_NOT_FOUND",
	"ISSUE_LEASE_KEY_SHAPE",
	"ISSUE_LEASE_KEY_UNKNOWN_PREFIX",
	"ISSUE_LEASE_KEY_PROJECT_MISMATCH",
	"ISSUE_SCOPE_HELD",
	"ISSUE_AT_REST",
] as const;
export type IssueTakeRefusalCode = (typeof ISSUE_TAKE_REFUSAL_CODES)[number];
export const ISSUE_TAKE_REFUSAL_STATUSES = {
	ISSUE_LEASE_HELD: 409,
	ISSUE_NOT_FOUND: 404,
	ISSUE_LEASE_KEY_SHAPE: 400,
	ISSUE_LEASE_KEY_UNKNOWN_PREFIX: 404,
	ISSUE_LEASE_KEY_PROJECT_MISMATCH: 400,
} as const satisfies RefusalStatuses<IssueTakeRefusalCode>;

export const ISSUE_UPDATE_REFUSAL_CODES = [
	"ISSUE_UPDATE_REFUSED",
	"SESSION_CONTEXT_DROPS_UNREAD_KEYS",
	"SESSION_CONTEXT_MISMATCH",
	"LEASE_HOLDER_UNKNOWN",
	"BRANCH_SELF_REFERENCE",
	"ASSIGNEE_NOT_MEMBER",
	"STATUS_MOVES_BY_TRANSITION",
	"PATTERN_REVIEW_PENDING",
	"PATTERN_RETURNED",
	"ISSUE_SCOPE_HELD",
	"PLAN_APPROVAL_PENDING",
	"PLAN_REQUIRED",
	...DESIGN_CHECK_CODES,
] as const;
export type IssueUpdateRefusalCode =
	(typeof ISSUE_UPDATE_REFUSAL_CODES)[number];

export const ISSUE_UPDATE_REFUSAL_STATUSES = {
	STATUS_MOVES_BY_TRANSITION: 400,
} as const satisfies RefusalStatuses<IssueUpdateRefusalCode>;

/** The rules a watch on an issue is refused by, by name (ISS-1638). */
export const WATCH_REFUSAL_CODES = [
	"WATCH_REFUSED",
	"WATCH_SOURCE_UNKNOWN",
	"WATCH_SOURCE_NOT_READABLE",
	"WATCH_PATTERN_INVALID",
	"WATCH_DEADLINE_PAST",
	"WATCH_ISSUE_UNKNOWN",
	/** No watch by that id stands on the issue, to withdraw or edit. */
	"WATCH_UNKNOWN",
	/** Withdrawing or editing a watch is the move of the run holding the issue. */
	"WATCH_NOT_HOLDER",
	/** A settled watch (tripped, passed, unwitnessed) keeps its outcome: withdraw it, never edit it. */
	"WATCH_SETTLED",
	/** An edit naming no field to change. */
	"WATCH_EDIT_EMPTY",
	"WATCH_SCOPE_INVALID",
	"WATCH_RUN_LOG_NOT_CONNECTED",
	"WATCH_WORKFLOW_UNKNOWN",
	"WATCH_WORKFLOW_AMBIGUOUS",
	"WATCH_RUN_LOG_UNREADABLE",
] as const;
export type WatchRefusalCode = (typeof WATCH_REFUSAL_CODES)[number];

export interface LeaseSeat {
	seat: string | null;
	box: boolean;
	seats: string[];
}
