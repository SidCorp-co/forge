// The way through a refusal, and who may take it (ISS-1779, REQ-127 BC-1). A kernel refusal that
// only says "no" leaves an agent to wait for a person; the release, merge, transition and case doors
// answer with the act that resolves the refusal and the authority that may take it, so an agent
// holding that authority opens it itself and records the act. The refusal stays a refusal: nothing
// here relaxes a rule, it only says how to meet it. Core appends the sentence to each row's detail
// (`core/src/lib/refusal.ts:refusalEnvelope`), so both doors say it the same way.

import { CASE_REFUSAL_CODES } from "./cases.js";
import { CHECKLIST_REFUSAL_CODES } from "./checklists.js";
import { GATE_CATALOG, KERNEL_RULES } from "./gate-profiles.js";
import { ISSUE_TRANSITION_REFUSAL_CODES } from "./issue-machine.js";
import { MERGE_REFUSAL_CODES } from "./issues.js";
import { RELEASE_REFUSAL_CODES } from "./releases.js";

/** The four doors whose refusals say their way through. */
export const WAY_DOORS = ["release", "merge", "transition", "case"] as const;
export type WayDoor = (typeof WAY_DOORS)[number];

/** What to do to meet a refusal, and who may do it. */
export interface RefusalWay {
	way: string;
	opens: string;
}

/** The marker a sentence carries once core has appended the way, so it is appended once. */
export const WAY_MARKER = "Way through:";

const DOOR_CODES: Readonly<Record<WayDoor, readonly string[]>> = {
	release: RELEASE_REFUSAL_CODES,
	merge: MERGE_REFUSAL_CODES,
	transition: ISSUE_TRANSITION_REFUSAL_CODES,
	case: CASE_REFUSAL_CODES,
};

/** What a door says for a code with no entry of its own: read the detail, meet it, repeat the call. */
const DOOR_DEFAULT: Readonly<Record<WayDoor, RefusalWay>> = {
	release: {
		way: "meet what the sentence above names through the release door (POST /api/projects/:id/release-batches, its /approvals and /finish acts), then repeat the same call",
		opens:
			"the project's release master for roster, record and version steps; someone holding releases.approve for an approval",
	},
	merge: {
		way: "record what the sentence above names on the issue (its merge check, review, landing commit or carrier), then repeat the same mark",
		opens:
			"the run holding the issue's lease records its own landing; a project admin holding project.admin relaxes a gate that the sentence names",
	},
	transition: {
		way: "meet the guard the sentence above names on the issue (GET /api/issues/:id for what it holds), then repeat the move with its reason",
		opens:
			"the run holding the issue's lease moves it; a person holding releases.approve moves it when no run holds it",
	},
	case: {
		way: "say again as a seat the case holds, with the fields the sentence above names (GET /api/cases/:caseId lists its seats and who it waits on)",
		opens:
			"the holder of the seat the case waits on; a master of the case's project adds a seat through POST /api/cases/:caseId/participants",
	},
};

const APPROVER = "someone holding releases.approve";
const ADMIN = "a project admin holding project.admin";
const SOURCE_BINDER =
	"project.admin, at POST /api/integration-connections/:id/bindings: an agent holding project.admin first, the owner last";
const HOLDER = "the run holding the issue's lease";

const RELEASE_NOTE_WAY =
	"set `releaseNotes` on the issue first: { section, userFacing } with the one plain line a user would read, or { section: 'Skip', userFacing: '-' } when the change has no user-facing half";

const ASK_APPROVAL =
	"ask the approval for this release run with POST /api/projects/:id/release-batches/:runId/approvals (evidence: { environment, commit, reading }, and a note)";

/** The entries that say more than their door's default; keyed by the code they answer. */
const WAYS: Readonly<Record<string, RefusalWay>> = {
	// release: approval prerequisites
	RELEASE_APPROVAL_REQUIRED: {
		way: `${ASK_APPROVAL}, then end your turn until it is decided; every production act (the deploy included) names this run by its pipelineRunId`,
		opens: `${APPROVER} decides it (POST /api/projects/:id/release-batches/:runId/approvals/:approvalId/decision); the project's gates.overrides.release_approval, set by ${ADMIN}, turns the gate off where the project does not want one`,
	},
	RELEASE_AWAITING_APPROVAL: {
		way: "the run is parked on the approval it asked: end your turn and do not abort the run; the decision reaches it in this session or as a new release job",
		opens: `${APPROVER} decides the waiting request`,
	},
	RELEASE_APPROVAL_PENDING: {
		way: "a request already waits for its decision: wait for it, and ask again only after it is decided",
		opens: `${APPROVER} decides the waiting request`,
	},
	RELEASE_APPROVAL_RETURNED: {
		way: `answer the reason the approver returned it with, then ${ASK_APPROVAL} again, or abort the run naming that reason`,
		opens: `${APPROVER} decides the new request`,
	},
	RELEASE_DRAFT_NOT_APPROVABLE: {
		way: "a cut release is decided on its pending request: read GET /api/projects/:id/releases/:version and call the path its pendingApproval.decide names; where the sentence above names no cut release, there is no decision to take yet",
		opens: `${APPROVER} decides the waiting request`,
	},
	RELEASE_APPROVAL_NOT_PENDING: {
		way: "the request was decided already: read it (releases.get) and, if a new decision is needed, ask a new approval for the run",
		opens: `the run's release master asks; ${APPROVER} decides`,
	},
	RELEASE_APPROVAL_SHAPE: {
		way: "resend the approval body in the shape the sentence above names: evidence { environment, commit, reading } and, for a carry, { issue, n } entries with a why",
		opens: "the release master asking the approval",
	},
	RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT: {
		way: "name an environment the project declares as the evidence's environment (GET /api/projects/:id/config lists them)",
		opens: "the release master asking the approval",
	},
	RELEASE_ABORT_AWAITS_APPROVAL: {
		way: "do not abort: end your turn and let the decision reach the run; a return names why, and then you answer it or abort with that reason",
		opens: `${APPROVER} decides it, or a person ends the run`,
	},
	RELEASE_RUN_CONCLUDED: {
		way: "cut a new release run for the work and ask its approval; a concluded run takes none",
		opens: "the project's release master",
	},
	RELEASE_VERSION_UNDECIDED: {
		way: "decide the version for the draft release (releases.name, or the cut naming a version above the highest the project holds)",
		opens: `${ADMIN}, or the release master where the project names none`,
	},
	RELEASE_CRITERIA_UNEARNED: {
		way: "get each open criterion a passing verdict on the running build (the independent judge's verdict, or the builder's where the project allows it), or move it out on the record before the release",
		opens: `the judge of the issue's criteria; ${ADMIN} relaxes gate release_criteria`,
	},
	RELEASE_RECORD_MISSING: {
		way: "write the release record for the landing: POST /api/projects/:id/release-records with the version and the issues it shipped",
		opens: "the master that landed the work",
	},
	RELEASE_WORK_UNMERGED: {
		way: "mark the issue's merge (POST /api/issues/:id/merge naming the commit) before it joins a release",
		opens: `${HOLDER} marks its own landing`,
	},
	RELEASE_ROSTER_EMPTY: {
		way: "land and mark work first; a release carries an issue once its merge is recorded, or a cleanup run's landings named by `cleanupRun` with `name` and `summary`",
		opens: "the master that lands the work",
	},
	RELEASE_ROSTER_OVERSIZE: {
		way: "cut the release with fewer issues (name the issues to carry) and release the rest in the next one",
		opens: "the project's release master",
	},
	// the criteria add the sentence names, not the release door: no record or cut meets these (ISS-1880)
	RELEASE_RECORD_NO_CRITERIA: {
		way: "give each issue the sentence names its criteria (PUT /api/issues/:id/criteria with { criteria: [{ statement }] }), judge them on the running build, then repeat the record",
		opens: `${HOLDER} adds its criteria`,
	},
	RELEASE_RECORD_EMPTY: {
		way: "name the issues the record carries in `issueIds`; a release that carries none yet is written only where production is declared and with its `version`, and an issue is then moved onto it with POST /api/projects/:id/releases/:version/roster-corrections and `from`",
		opens: "the project's release master",
	},
	RELEASE_LIVE_NO_PRODUCTION: {
		way: "where the sentence names an issue holding no criteria, add them (PUT /api/issues/:id/criteria with { criteria: [{ statement }] }), judge them, then record again; where it names none, declare a production environment in the project document (PUT /api/projects/:id/config)",
		opens: `${HOLDER} adds criteria; ${ADMIN} declares production`,
	},
	RELEASE_STANDING_DRAFT: {
		way: "where the sentence names an issue holding no criteria, add them (PUT /api/issues/:id/criteria with { criteria: [{ statement }] }) and record again; otherwise declare the draft live (POST /api/projects/:id/releases/:version/standing with { decision: live }) where its work is already served, or cut it",
		opens: `${HOLDER} adds criteria; the project's release master declares or cuts`,
	},
	NO_RELEASE_GATE: {
		way: "record the landing the release stands on (a merge mark or a release record) so the release has a gate to read",
		opens: "the master that landed the work",
	},
	RELEASE_TARGET_UNDECLARED: {
		way: "declare the production environment in the project config (GET then PUT /api/projects/:id/config with baseRevision)",
		opens: ADMIN,
	},
	BATCH_IN_FLIGHT: {
		way: "finish or abort the release already in flight (GET /api/projects/:id/release-batches), then cut this one; a critical issue's hotfix cut does not wait for it",
		opens: "the master holding the release run in flight",
	},
	CLAIM_CONFLICT: {
		way: "another writer holds the issue: wait for the next sweep, or read the claim (GET /api/issues/:id) and ask its holder to release it",
		opens: "the holder of the claim",
	},
	NO_RUNNER_ONLINE: {
		way: "bring a runner serving the project online, then repeat the cut",
		opens: "the owner of a runner bound to the project",
	},
	RELEASE_POOL_EMPTY: {
		way: "bind a runner to the project for releases, then repeat the cut",
		opens: `${ADMIN}, or the owner of the runner`,
	},
	RELEASE_THROUGH_CHANGE_REQUESTS: {
		way: "file a change request for the landing: this project releases through change requests, not by a landing recorded by hand",
		opens: "the master of the project, through its host's change request",
	},
	RELEASE_DEPLOYED_OUTSIDE: {
		way: "make the release tag the deploy reads with POST /api/projects/:id/release-tags { version, commit } (never push it by hand), deploy outside Forge as the project does, then write the release record of that deploy; no cut is made",
		opens: "the master that deployed",
	},
	RELEASE_TAG_NOT_DEPLOYED_OUTSIDE: {
		way: "cut the release with POST /api/projects/:id/release-batches, which tags the commit it names itself; a release Forge already recorded shipped gets its missing tag from POST /api/projects/:id/release-tags { version, commit } naming that release's version; a project with no production environment records its landing with POST /api/projects/:id/release-records",
		opens: "the project's release master",
	},
	RELEASE_TAG_NOT_SHIPPED: {
		way: "finish the release first (POST /api/projects/:id/release-batches/:runId/finish names the commit it shipped), then send POST /api/projects/:id/release-tags { version, commit } again; a release that ended unshipped gets no tag",
		opens: "the project's release master",
	},
	RELEASE_TAG_COMMIT_NOT_RECORDED: {
		way: "correct `commit` to the commit the sentence names, the one the release was recorded shipping, and send POST /api/projects/:id/release-tags again",
		opens: "the project's release master",
	},
	RELEASE_TAG_COMMIT_UNKNOWN: {
		way: "bind the source host that holds the shipped commit (the repository the release was built from), or attach the commit production truly served with POST /api/projects/:id/release-batches/:runId/shipped-commit, then send POST /api/projects/:id/release-tags again",
		opens: SOURCE_BINDER,
	},
	RELEASE_TAG_COMMIT_NOT_LANDED: {
		way: "land the change first (POST /api/issues/:id/merge-pull-request), then send the commit the merge made",
		opens: "the project's release master",
	},
	RELEASE_TAG_VERSION_WORN: {
		way: "correct `version` to the version this deploy ships, one no release of the project wears yet (GET /api/projects/:id/releases lists them), and send POST /api/projects/:id/release-tags again; a release already on record keeps the tag it has",
		opens: "the master that deploys",
	},
	RELEASE_TAG_VERSION_BEHIND: {
		way: "correct `version` to the version this deploy ships, above the highest the sentence names, and send POST /api/projects/:id/release-tags again",
		opens: "the master that deploys",
	},
	RELEASE_TAG_COMMIT_SHAPE: {
		way: "correct `commit` to the whole 40-character sha the deploy builds, as the source host names it, and send the same call again",
		opens: "the master that deploys",
	},
	RELEASE_VERSION_SHAPE: {
		way: "correct `version` to X.Y.Z (a pre-release suffix allowed, a leading `v` optional) and send the same call again",
		opens: "the caller that sent it",
	},
	RELEASE_TAG_CONFLICT: {
		way: "send the commit the tag already stands on if that is the commit the deploy builds, or delete or rename the wrong tag on the source host, then send the same call again; Forge never moves a tag",
		opens:
			"the master that deploys; a maintainer of the repository for a tag on the host",
	},
	RELEASE_TAG_NO_SOURCE_HOST: {
		way: "bind the project's source host (its repository connection) so Forge can read and write tags, then send the same call again",
		opens: SOURCE_BINDER,
	},
	RELEASE_TAG_HOST_FAILED: {
		way: "send the same call again (nothing was changed); if it fails the same way, check that the project's source host binding can read and write tags, then repeat",
		opens: "the master that deploys; an admin of the source host binding",
	},
	RELEASE_HELD_BY_ENDED_RUN: {
		way: "abort the ended release run saying what it carried (its abort is owed), or let the sweep release the claim, then repeat the cut",
		opens: "the project's release master",
	},
	RELEASE_GATE_CHECK_RED: {
		way: "fix the declared check on the commit to deploy, and the cut runs again",
		opens: `the builder of the change; ${ADMIN} sets gate declared_gate to advise`,
	},
	RELEASE_GATE_CHECK_PENDING: {
		way: "wait for the declared check to finish on the commit, then repeat the cut",
		opens: "nobody: the check's own run settles it",
	},
	RELEASE_GATE_CHECK_SILENT: {
		way: "run the declared check on this commit, or declare no validation gate in the project config",
		opens: ADMIN,
	},
	RELEASE_GATE_CHECK_UNREAD: {
		way: "fix the source host read (its credential or its binding), then repeat the cut",
		opens: ADMIN,
	},
	RELEASE_SHIPPED_IN_OWED: {
		way: "record which release shipped the issue, read with git: POST /api/projects/:id/release-records with a shipped-in entry for it",
		opens: "the master that marked the merge",
	},
	// merge
	MERGE_CHECK_MISSING: {
		way: "record a passing merge check at the landing commit (POST /api/issues/:id/merge-check with its report; the batch's merge-check run writes it), then mark the merge again",
		opens: `${HOLDER} or the master of the batch; ${ADMIN} turns gate merge_check off where the project's profile allows it`,
	},
	MERGE_REVIEW_MISSING: {
		way: "have an independent reviewer record a review of the landing commit on the issue, then mark the merge again",
		opens: `a reviewer who is not the builder; ${ADMIN} turns gate merge_review off where the project's profile allows it`,
	},
	MERGE_GATE_LOG_MISSING: {
		way: "run the landing gate over the landed commit and post its whole log, ending GATE_EXIT=<code>, with POST /api/issues/:id/gate-log ({ head, log }); a log ending GATE_EXIT=0 at that commit (or at the head of the passing merge check covering it) lets the mark through",
		opens: `${HOLDER} or the master of the batch; ${ADMIN} turns gate landing_evidence off where the project's profile allows it`,
	},
	MERGE_VERDICT_MISSING: {
		way: "have a checker other than the builder record a verdict on each criterion named (POST /api/issues/:id/verdicts, or a reviewer's POST /api/issues/:id/review), then mark the merge again",
		opens: `a reviewer or judge run that is not the builder; ${ADMIN} turns gate landing_evidence off where the project's profile allows it`,
	},
	MERGE_NOT_RECORDED: {
		way: "mark the issue's merge first (POST /api/issues/:id/merge naming the commit), then release it",
		opens: HOLDER,
	},
	MARK_ALREADY_STANDS: {
		way: "the mark already stands: read the issue (GET /api/issues/:id); to replace the commit, unmark and mark again, naming the commit",
		opens: `${HOLDER}, or ${APPROVER} for a closed issue's correction`,
	},
	COMMIT_NOT_WHOLE: {
		way: "resend the whole 40-character commit sha (git rev-parse <ref>)",
		opens: HOLDER,
	},
	RELEASE_MERGE_NOT_APPROVED: {
		way: "approve the release first (its approval act), then merge its change requests in the declared order",
		opens: APPROVER,
	},
	CONTRACT_VERSION_UNRECORDED: {
		way: "record the contract version that holds the changed file, then mark the merge again",
		opens: "the master of the project that owns the contract",
	},
	CONTRACT_VERSION_UNDECIDED: {
		way: "get the proposed contract version decided, then mark the merge again",
		opens: "the contract's owner, deciding the version",
	},
	// transition
	NOT_THE_HOLDER: {
		way: "take the issue's lease first (the take act of the issue door) or have its holder move it",
		opens: `${HOLDER}; ${APPROVER} moves it when no run holds it`,
	},
	NO_HOLDER: {
		way: "take the issue's lease first (the take act of the issue door), then repeat the move",
		opens: `the run that takes the lease; ${APPROVER} moves it with no holder`,
	},
	ILLEGAL_TRANSITION: {
		way: "move along an edge the status offers (GET /api/issues/:id lists the moves open from it), or reach the target through its own act (merge mark, release record)",
		opens: `${HOLDER}`,
	},
	REOPEN_NOT_BY_REQUIREMENT_FAIL: {
		way: "take the issue's lease (the claim named above), move it to in_progress, and where every criterion passes land it for the release that moves it to awaiting_release; this move is refused the same way from reopen",
		opens: `the run that takes the lease; ${APPROVER} moves it with no holder`,
	},
	REOPEN_CRITERIA_NOT_PASSING: {
		way: "take the issue's lease (the claim named above), correct what the criteria named above lack, move it to in_progress, and once they pass land it for the release that moves it to awaiting_release; this move is refused the same way from reopen",
		opens: `the run that takes the lease; ${APPROVER} moves it with no holder`,
	},
	ISSUE_BLOCKED: {
		way: "settle the blocking issue (GET /api/issues/:id/dependencies names it), or retract the edge with a validUntil in the past where it no longer holds",
		opens:
			"the owner of the blocking issue; whoever filed the edge retracts it",
	},
	CONTRACT_WAIT_UNSETTLED: {
		way: "wait for the provider's contract version the issue waits on, or retract the wait (GET /api/issues/:id/contract-waits)",
		opens: "the provider project's master, by releasing its version",
	},
	PLAN_REQUIRED: {
		way: "record the issue's plan on the issue and have it approved where the project asks, then repeat the move",
		opens: `${HOLDER}; the approver the project names approves the plan`,
	},
	CLOSE_REQUIRES_SHIPPED: {
		way: "let a release close it: mark the merge and write the release record, which moves it to awaiting_release and closes it",
		opens: `${HOLDER}, or ${APPROVER}`,
	},
	CLOSE_ONLY_BY_RELEASE: {
		way: "do not close it: the release that ships its merge closes it",
		opens: "the release that shipped it",
	},
	CLOSE_CRITERION_UNPLACED: {
		way: "name where each unmet criterion goes in `unmet` on the close (the next batch's issue, a new issue or the requirement), or, where its only gap is a timing already past, close it accepted-missed with a reason",
		opens: HOLDER,
	},
	CLOSE_ACCEPTED_MISSED_REASON_REQUIRED: {
		way: "send `reason` on each `unmet` entry naming `\"to\":\"accepted_missed\"`",
		opens: HOLDER,
	},
	CLOSE_CRITERION_UNBUILT: {
		way: "land its work and mark that landing naming it in `criteria` (POST /api/issues/:id/merge), or move it out in `unmet` with its destination",
		opens: HOLDER,
	},
	CLOSE_LIVE_CRITERION_UNMET: {
		way: "record a passing verdict for each live criterion on the running build, or move it out in `unmet` with its destination",
		opens: `the judge of the criteria; ${HOLDER} moves a criterion out`,
	},
	CLOSE_RELEASE_NOTE_MISSING: {
		way: RELEASE_NOTE_WAY,
		opens: HOLDER,
	},
	AWAITING_RELEASE_BY_RELEASE_ONLY: {
		way: "do not move it: mark the merge (POST /api/issues/:id/merge), then cut or record the release naming the issue, which moves it",
		opens: "the project's release master",
	},
	AWAITING_RELEASE_NOTE_MISSING: {
		way: RELEASE_NOTE_WAY,
		opens: HOLDER,
	},
	AWAITING_RELEASE_NO_CRITERIA: {
		way: "record the issue's criteria (PUT /api/issues/:id/criteria with [{ n, statement }]), then release it again",
		opens: HOLDER,
	},
	DROP_STRANDS_REQUIREMENT: {
		way: "make one of the three calls the refusal names for each requirement it would strand, then drop the issue again",
		opens: "the project's master, who keeps a requirement's issues",
	},
	CLOSE_NO_CRITERIA: {
		way: "record the issue's criteria (PUT /api/issues/:id/criteria with [{ n, statement }]) and their verdicts, then close",
		opens: HOLDER,
	},
	CLOSE_CRITERIA_TEXT_UNREAD: {
		way: "record the criteria the text holds (PUT /api/issues/:id/criteria with [{ n, statement }]), then close",
		opens: HOLDER,
	},
	DESIGN_NOT_DELIVERED: {
		way: "get the issue's design revisions approved; a design-only issue closes once they are, and delivered work of any other kind is marked and closed by its release",
		opens: "the approver of the workflow design",
	},
	OPEN_QUESTIONS: {
		way: "answer or void each open question the issue holds (GET /api/issues/:id lists them), then repeat the move",
		opens:
			"the person owing the answer, or the run holding the issue voiding a question it no longer needs",
	},
	TRANSITION_REASON_REQUIRED: {
		way: "repeat the move with a `reason` saying why",
		opens: HOLDER,
	},
	WAITING_KIND_REQUIRED: {
		way: "repeat the move with the `waitingKind` naming what the issue waits for",
		opens: HOLDER,
	},
	STALE_TRANSITION: {
		way: "re-read the issue (GET /api/issues/:id) and repeat the move from its current status",
		opens: HOLDER,
	},
	PERMISSION_FORBIDDEN: {
		way: "have the move made by a caller holding the permission the sentence names, or ask the project's admin to grant it",
		opens: ADMIN,
	},
	// case
	CASE_NOT_FOUND: {
		way: "list the project's cases (GET /api/projects/:id/cases) and use an id it holds",
		opens: "any member who can read the project",
	},
	CASE_SAYER_NOT_PARTICIPANT: {
		way: "say as a seat the case holds (GET /api/cases/:caseId), or have the seat added through POST /api/cases/:caseId/participants",
		opens: "a master of the case's project adds the seat",
	},
	CASE_ROLE_CANNOT_SAY: {
		way: "say through the room agent, or as one of the speaking roles the sentence names",
		opens: "the room agent of the case's room",
	},
	CASE_ROLE_NOT_HELD: {
		way: "say as a seat the caller holds the permission for, or have a caller holding it say it",
		opens: `${ADMIN} grants the permission on the seat's project`,
	},
	CASE_RESOLVED: {
		way: "open a new case for the matter: a resolved case takes no say, wait or seat",
		opens: "the master of the case's project, or the room agent",
	},
	CASE_NOT_YOURS_TO_MOVE: {
		way: "say without waitOn, resolve or followUpAt to add to the log, or wait until the seat the case waits on says; where it waits on the owner and he already answered in its thread, a room agent cites his own message (ownerMessage) with the move, and where his answer is in the case's log the case's master resolves it with answeredIn: that entry's seq; where later events overtook his wait, the case's master records it with overtaken { evidence }",
		opens: "the seat the case waits on",
	},
	CASE_OVERTAKEN_EVIDENCE_REQUIRED: {
		way: "resend with overtaken.evidence naming the issue, release, sha or log entry that shows the wait was overtaken",
		opens: "the master of the case's project",
	},
	CASE_OVERTAKEN_NO_OWNER_WAIT: {
		way: "read the case: only one waiting on the owner is recorded as overtaken; another is moved by the seat it waits on",
		opens: "the master of the case's project",
	},
	CASE_NOTHING_TO_TAKE_UP: {
		way: "say without takeUp: a wait never recorded as overtaken is still listed",
		opens: "the owner",
	},
	CASE_ESCALATION_NEEDS_OPTIONS: {
		way: "resend with at least two options (each a label) and a recommendation so the owner can decide",
		opens: "the seat that escalates",
	},
	CASE_OUTCOME_REQUIRED: {
		way: "resend the resolve with its outcome written",
		opens: "the seat that resolves",
	},
};

/**
 * A checklist refusal is its own way through: each row names the question, its field and the answer
 * it takes, and ends with the gate sentence naming what relaxes it, so nothing is appended to it.
 */
const SELF_SAYING: readonly string[] = CHECKLIST_REFUSAL_CODES;

/** The door a refusal code belongs to, in the order release, merge, transition, case. */
export function wayDoorOf(code: string): WayDoor | null {
	for (const door of WAY_DOORS)
		if (DOOR_CODES[door].includes(code)) return door;
	return null;
}

/**
 * The way through a refusal code and who may take it; null for a code of no door of the four.
 * An entry of its own wins over its door's default; a code one gate alone owns adds the gate's relaxing,
 * and a code a kernel rule owns says no profile relaxes it.
 */
export function refusalWayOf(code: string): RefusalWay | null {
	if (SELF_SAYING.includes(code)) return null;
	const door = wayDoorOf(code);
	const own = WAYS[code];
	if (!door && !own) return null;
	const base = own ?? DOOR_DEFAULT[door as WayDoor];
	const owners = GATE_CATALOG.filter((g) =>
		(g.codes as readonly string[]).includes(code),
	);
	// A code several gates list (PERMISSION_FORBIDDEN) names none of them, so no gate's relaxing is advised.
	const gate = owners.length === 1 ? owners[0] : undefined;
	if (gate) {
		const relaxable = gate.modes.some((m) => m !== "enforce");
		return {
			way: relaxable
				? `${base.way}. Where the project does not want gate ${gate.id} (${gate.title}), relax it: GET then PUT /api/projects/:id/config with gates.overrides.${gate.id} and a reason`
				: `${base.way}. No profile relaxes gate ${gate.id}`,
			opens: base.opens,
		};
	}
	const kernel = KERNEL_RULES.find((r) =>
		(r.codes as readonly string[]).includes(code),
	);
	if (kernel) {
		return {
			way: `${base.way}. No gate profile relaxes it (${kernel.id}): it is met, never switched off`,
			opens: base.opens,
		};
	}
	return base;
}

/** The sentence core appends to a refusal row's detail, or null where the code is no door's. */
export function refusalWaySentence(code: string): string | null {
	const w = refusalWayOf(code);
	if (!w) return null;
	return `${WAY_MARKER} ${w.way}. Who may take it: ${w.opens}.`;
}

/** Every code the four doors refuse with, for a test that none is left without a way. */
export function wayCodes(): readonly string[] {
	return [...new Set(WAY_DOORS.flatMap((d) => DOOR_CODES[d]))].filter(
		(c) => !SELF_SAYING.includes(c),
	);
}

/** The codes with an entry of their own, for a test that each names a code a door refuses with. */
export const OWN_WAY_CODES: readonly string[] = Object.keys(WAYS);
