// The one durable outbox (pattern v2, BC-18; ADR 0008): every fact another module reacts to is one of
// these events, written to `pipeline_outbox` in the transaction of the act it reports and delivered
// to its consumers by the outbox worker. A type is listed only while a consumer reads it.

import type { BoxChangedFrame } from "./boxes.js";
import type { FeedbackSeverity } from "./feedback.js";
import type { MergedHead } from "./landing-artifacts.js";
import type { LessonEventPayloads } from "./lessons.js";
import type { MachineEntity, StateOf } from "./machines.js";
import type { StewardEventPayloads } from "./steward.js";

export const OUTBOX_EVENT_TYPES = [
	"issue.created",
	"issue.updated",
	"issue.transitioned",
	"issue.dependency.changed",
	"issue.landedWorkLeft",
	"job.transitioned",
	"run.transitioned",
	"comment.created",
	"comment.updated",
	"comment.deleted",
	"comment.mentioned",
	"question.answered",
	"question.asked",
	"question.transitioned",
	"notification.created",
	"notification.read",
	"user.preferencesChanged",
	"skill.syncRequested",
	"runner.provisionRequested",
	"runner.provisionStatus",
	"source.pushed",
	"source.reviewed",
	"integration.changed",
	"workflow.designDecided",
	"channel.documentPublished",
	"channel.gateAsked",
	"channel.gateDecided",
	"channel.threadHeld",
	"contract.versionApproved",
	"contract.requested",
	"ecosystem.buildOwed",
	"requirement.created",
	"requirement.transitioned",
	"requirement.agreed",
	"requirement.returned",
	"requirement.delivered",
	"requirement.accepted",
	"feedback.filed",
	"intake.answered",
	"feedback.verifyAsked",
	"feedback.verifySettled",
	"feedback.reporterTold",
	"release.cut",
	"release.shipped",
	"release.committed",
	"release.approvalDecided",
	"verdict.recorded",
	"credential.tokenChanged",
	"secret.slotFilled",
	"runner.changed",
	"job.changed",
	"session.changed",
	"device.pushed",
	"session.pushed",
	"issue.pushed",
	"conversation.pushed",
	"preview.transitioned",
	"box.changed",
	"mockup.transitioned",
	"chat.replied",
	"room.replied",
	"suggestion.proposed",
	"standing.stuck",
	"standing.changed",
	"release.held",
	"decision.settled",
	"case.seatWoken",
	"case.masterSaid",
	"roomAsk.asked",
	"workOrder.filed",
] as const;
export type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[number];

/** What a runner change tells its rooms: always which runner and which project, so web can refresh that project's runner list. */
export interface RunnerChange {
	runnerId: string;
	projectId: string;
	status?: string;
	reason?: string;
	type?: string;
}

/** The job frames a browser is told; `job.cancel` is the box's command and never reaches one. */
export type JobFrameName =
	| "job.dispatched"
	| "job.cancelled"
	| "job.cancelRequested"
	| "job.failed"
	| "job.completed"
	| "job.resumed";

/** What a job move tells its readers: always which job and which project, so web can refresh that project's run list. */
export interface JobChange {
	jobId: string;
	projectId: string;
	status?: string;
	exitCode?: number | null;
	error?: string | null;
}

/** A box asked to stop one of its jobs. */
export interface JobCancel {
	jobId: string;
	projectId: string;
	reason?: string;
}

/**
 * The route a merge stamp arrived by (github-merge-sequence `m-stamp`): the host's webhook
 * (`event`), Forge's own merge (`kernel`), a mark whose commit Forge read from the repository or its
 * record of the pull request (`repository`), a mark resting on its writer's word (`mark`), or the
 * approval of the design revision the issue drew (`design`, ISS-262), or a person's correction of a
 * closed issue's misread landing (`correction`, ISS-1027).
 */
export const MERGE_STAMP_VIAS = [
	"event",
	"kernel",
	"repository",
	"mark",
	"design",
	"correction",
] as const;
export type MergeStampVia = (typeof MERGE_STAMP_VIAS)[number];

/** Who acted. A runner box, the sweeper or the system records as a device, always an agent. */
export interface OutboxActor {
	type: "user" | "device";
	id: string;
	agency: "human" | "agent";
}

/**
 * The machines whose kernel moves are events, and the target states that are. `"every"` emits each
 * move; a list emits only moves into those states. A machine absent here emits nothing: its moves
 * are recorded in `kernel_transitions` and no module reacts to them.
 */
export const TRANSITION_EVENTS = {
	issue: "every",
	job: ["done", "failed"],
	run: "every",
	// an answer is its `question.answered`, which carries what was said (REQ-12 BC-18, ISS-1181)
	question: ["void", "expired"],
	preview: "every",
	// each stored move is a step change its author is told of (REQ-34 BC-21, notify-requirements.ts)
	requirement: "every",
	// a reason given on a decision is a correction a lesson learns from (REQ-50 BC-1, lessons/mockup-corrections.ts)
	mockup: ["accepted", "returned"],
} as const satisfies {
	readonly [E in MachineEntity]?: "every" | readonly StateOf<E>[];
};
export type TransitionEventEntity = keyof typeof TRANSITION_EVENTS;

export function transitionEventType<E extends TransitionEventEntity>(
	entity: E,
): `${E}.transitioned` {
	return `${entity}.transitioned`;
}

export function emitsTransition(
	entity: string,
	to: string,
): entity is TransitionEventEntity {
	if (!Object.hasOwn(TRANSITION_EVENTS, entity)) return false;
	const which = TRANSITION_EVENTS[entity as TransitionEventEntity];
	return which === "every" || (which as readonly string[]).includes(to);
}

/** One kernel move, as `kernel_transitions` records it, with the row's project and issue. */
interface TransitionEvent<E extends TransitionEventEntity> {
	entity: E;
	id: string;
	projectId: string;
	/** The issue the row belongs to; for an issue move, the issue itself. */
	issueId: string | null;
	from: StateOf<E>;
	to: StateOf<E>;
	/** The version of the machine that judged the move; `from` and `to` are its states. */
	machineVersion: number;
	reason: string | null;
	actor: OutboxActor;
	/** When the move was written (ISO 8601). */
	at: string;
}

/** One error-tracker issue as the error-tracking port reads it; free text is already sanitised. */
export interface ErrorTrackerIssue {
	id: string;
	shortId: string | null;
	status: string | null;
	substatus: string | null;
	level: string | null;
	count: number | null;
	userCount: number | null;
	firstSeen: string | null;
	lastSeen: string | null;
	permalink: string | null;
	projectSlug: string | null;
	title: string | null;
	culprit: string | null;
	metadataValue: string | null;
}

/** The declared error-tracker target an issue was confined to. */
export interface ErrorTrackerTarget {
	label: string;
	organizationSlug: string;
	projectSlug?: string;
}

interface IssueSnapshot {
	title: string;
	description: string | null;
	descriptionFormat?: string;
	priority: string;
	category: string | null;
	reportedBy: string | null;
	assigneeId: string | null;
	labels: string[];
}

/** A fail a `verdict.recorded` carries: what was judged, and who judged it. */
export interface VerdictFailed {
	/** The issue criterion judged, or null where the fail was recorded at the requirement. */
	criterion: number | null;
	/** The requirement criterion judged there, as `REQ-<n> BC-<n>`; null on an issue criterion. */
	requirement: string | null;
	reason: string | null;
	authorUserId: string | null;
	authorDeviceId: string | null;
	agency: "human" | "agent";
	/**
	 * Why a fail recorded at the requirement leaves the issue it names where it is (ISS-756): its own
	 * criteria tracing the BC pass at its landing, or it is still being built and owns what is
	 * missing. Said on the issue, which is not moved. Null or absent: the fail sends it back.
	 */
	stays?: string | null;
}

export interface OutboxEventPayloads
	extends StewardEventPayloads,
		LessonEventPayloads {
	"issue.created": {
		issueId: string;
		projectId: string;
		actor: OutboxActor;
		status: StateOf<"issue">;
		snapshot: IssueSnapshot;
	};
	"issue.updated": {
		issueId: string;
		projectId: string;
		actor: OutboxActor;
		fields: string[];
		before: Record<string, unknown>;
		after: Record<string, unknown>;
		/** Set by the merge stamp alone: the route the merge arrived by. */
		via?: MergeStampVia;
		/** The act also moved the issue's work step: the project's Now is refreshed from this event (ISS-1181). */
		stepMoved?: true;
	};
	"issue.transitioned": TransitionEvent<"issue">;
	/**
	 * The reconciler's wedge pass left an `in_progress` issue nothing holds because its merge stands
	 * (ISS-564): no status moves by itself, so the master is woken to move it to `awaiting_release`.
	 * Written once per mark, beside the notice that says so on the issue.
	 */
	"issue.landedWorkLeft": {
		issueId: string;
		projectId: string;
		/** ISO 8601: when the mark the work stands on was recorded. */
		mergedAt: string;
		commit: string | null;
		landing: string | null;
	};
	"job.transitioned": TransitionEvent<"job">;
	"run.transitioned": TransitionEvent<"run">;
	"question.transitioned": TransitionEvent<"question">;
	/** A preview moved (REQ-39); a failure's `reason` is its `PreviewFailureReason`. */
	"preview.transitioned": TransitionEvent<"preview">;
	/** A Forge Box moved or was acted on (ISS-1276): the Boxes page and the issue's box row refetch. */
	"box.changed": BoxChangedFrame;
	/** A mockup was accepted or returned; its `reason` is what the decider said. */
	"mockup.transitioned": TransitionEvent<"mockup">;
	/**
	 * A requirement's stored status moved (defer, undefer, drop, a move into delivery). An agree, an
	 * accept and a move to delivered are their act's own `requirement.agreed`, `.accepted` and
	 * `.delivered`, which carry the revision (REQ-12 BC-18, ISS-1181).
	 */
	"requirement.transitioned": TransitionEvent<"requirement">;
	/** A question was written open, by any door; a void and an expiry are its `question.transitioned`, an answer its `question.answered`. */
	"question.asked": {
		questionId: string;
		projectId: string;
		issueId: string | null;
	};
	"comment.created": {
		issueId: string;
		projectId: string;
		actor: OutboxActor;
		authored: "human" | "agent";
		commentId: string;
		body: string;
		parentId?: string | null;
	};
	"comment.updated": {
		issueId: string;
		projectId: string;
		actor: OutboxActor;
		commentId: string;
		before: string;
		after: string;
		/** An intent correction (ISS-585): what the comment was for, and what it is for now. */
		intent?: { before: string; after: string };
	};
	"comment.deleted": {
		issueId: string;
		projectId: string;
		actor: OutboxActor;
		commentId: string;
	};
	"comment.mentioned": {
		issueId: string;
		projectId: string;
		commentId: string;
		actor: OutboxActor;
		mentionedUserIds: string[];
	};
	/** An edge between two issues was added, changed (retracted or re-reasoned) or removed. */
	"issue.dependency.changed": {
		projectId: string;
		fromIssueId: string;
		toIssueId: string;
		kind: "blocks" | "relates" | "duplicates" | "parent" | "decomposes";
		change: "added" | "updated" | "removed";
	};
	"question.answered": {
		questionId: string;
		projectId: string;
		issueId: string | null;
		answeredBy: string;
		body: string;
	};
	"notification.created": {
		notificationId: string;
		userId: string;
		/** False only for a record joining a grouped delivery somebody was already interrupted by. */
		announce?: boolean;
		projectId: string | null;
		type: string;
		title: string;
		body?: string | null;
		severity: string;
		resolutionKey?: string | null;
		issueId: string | null;
		/** The actionable blocker or child of a dependency-stall wedge, beside the wedged `issueId`. */
		secondaryIssueId?: string | null;
		agentSessionId: string | null;
		/** The kept status report a `status_report` notice opens. */
		statusReportId?: string | null;
	};
	"notification.read": { notificationId: string; userId: string };
	"user.preferencesChanged": {
		userId: string;
		theme: string;
		/** The interface language the person chose; null follows each project's content language. */
		language: string | null;
	};
	/** An explicit push: the one thing that tells a device to pull its skills. */
	"skill.syncRequested": {
		projectId: string;
		projectSlug: string;
		deviceIds: string[];
		skillNames: string[] | null;
		actorUserId: string;
	};
	"runner.provisionRequested": {
		projectId: string;
		deviceId: string;
		runnerId: string;
	};
	"runner.provisionStatus": {
		projectId: string;
		runnerId: string;
		deviceId: string;
		status: string;
		detail: string | null;
	};
	/** A source host reported a push; `branch` is null where the ref named no branch. */
	"source.pushed": {
		projectId: string;
		bindingId: string;
		branch: string | null;
		commit: string | null;
	};
	/** A review was submitted on a change request, on the host or through Forge. */
	"source.reviewed": {
		projectId: string;
		headRef: string;
		repository: string;
		number: number;
		review: {
			id: string;
			reviewer: string;
			state: string;
			submittedAt: string | null;
			url: string | null;
			body: string | null;
		};
	};
	/** A project's integration binding or connection changed; open views refetch them. */
	"integration.changed": {
		projectId: string;
		bindingId?: string;
		connectionId?: string;
	};
	/** The approver decided a design this project proposed: an approve unblocks its builds, a return owes a revision. */
	"workflow.designDecided": {
		projectId: string;
		workflowId: string;
		decision: "approve" | "return";
		issueId: string | null;
	};
	/** A channel document was published, at submit or by its gate's approval; `projectId` is the side that sent it. */
	"channel.documentPublished": {
		projectId: string;
		documentId: string;
		number: string | null;
		subject: string;
		type: string;
		to: string[];
		/** The person who wrote it, who is not told of their own document; null when an agent wrote it. */
		authorPersonId: string | null;
	};
	/** A submitted channel document waits at its sending side's approve gate. */
	"channel.gateAsked": {
		projectId: string;
		documentId: string;
		number: string | null;
		subject: string;
		type: string;
	};
	/** An admin approved or returned a channel document at its gate. */
	"channel.gateDecided": {
		projectId: string;
		documentId: string;
		number: string | null;
		subject: string;
		published: boolean;
		decidedBy: string | null;
		note: string | null;
	};
	/** A person on one side held or released a channel thread; `projectId` is that side, `parties` every side of the thread. */
	"channel.threadHeld": {
		projectId: string;
		ecosystemId: string;
		thread: string;
		action: "hold" | "release";
		byId: string;
		reason: string | null;
		parties: string[];
	};
	/** A provider approved a version of one of its contracts; `consumerIds` are the projects consuming it. */
	"contract.versionApproved": {
		projectId: string;
		providerSlug: string;
		contractSlug: string;
		version: string;
		classification: string;
		consumerIds: string[];
		filer: { userId: string; agency: "human" | "agent" };
	};
	/** Another project's contract request landed as a draft requirement here (E2); this project's master owes its triage. */
	"contract.requested": {
		projectId: string;
		requirementId: string;
		key: string;
		revision: number;
		requestedByProjectId: string;
		contract: string;
	};
	/** A builder run of this project is open (a join, a push, a supersede), and its master owes it. */
	"ecosystem.buildOwed": { projectId: string };
	/** A requirement was created at revision 1, by any door; the intake assistant drafts it (REQ-34 BC-10). */
	"requirement.created": {
		projectId: string;
		requirementId: string;
		key: string;
	};
	/**
	 * A requirement was agreed, or re-agreed at a new head, and its master owes the breakdown. The
	 * act's one report of its move to agreed, where it made one (REQ-12 BC-18, ISS-1181).
	 */
	"requirement.agreed": {
		projectId: string;
		requirementId: string;
		key: string;
		revision: number;
		baselineSeq: number;
		/** The person's decision act: an agree from draft, or the accept of a revision that re-baselines. */
		act: "requirement.agree" | "revision.accept";
		/** When the act was written (ISO 8601). */
		at: string;
	};
	/** A signer returned a proposed revision to draft; an agent-written one is its master's to revise. */
	"requirement.returned": {
		projectId: string;
		requirementId: string;
		key: string;
		revision: number;
		authorAgency: "human" | "agent";
	};
	/** A feedback item was filed, by a person or by core for a breaking contract version (E3). */
	"feedback.filed": {
		projectId: string;
		feedbackId: string;
		severity: FeedbackSeverity;
	};
	/**
	 * A seat now holds a case (ISS-1536 phase 3): a wait named it, or the case's follow-up time came due
	 * for the seat holding it. A master's seat is woken into its pane; the durable half is
	 * `masters/owed-cases.ts`, read on the next box sweep.
	 */
	"case.seatWoken": {
		caseId: string;
		/** The case's own project. */
		projectId: string;
		seat: { role: string; projectId: string };
		why: "waiting" | "follow_up";
	};
	/**
	 * A master's seat said something in a case (ISS-1606): the room agent that asked it is told in the
	 * thread it asked from, since `case_wait` holds a turn for seconds and a master answers in minutes.
	 */
	"case.masterSaid": {
		caseId: string;
		/** The case's own project. */
		projectId: string;
		/** The log number of the master's message. */
		seq: number;
	};
	/**
	 * A room session asked a project's master a fact directly (ISS-1678): the master is woken into its
	 * pane; the durable half is `support/room-ask-owed.ts`, read on the next box sweep.
	 */
	"roomAsk.asked": {
		/** The project whose master is asked. */
		projectId: string;
		/** The `master_ask` action row. */
		askId: string;
	};
	/**
	 * A room agent filed a work order for a project's hands (ISS-1785): the master is woken into its
	 * pane; the durable half is the ledger (`support/work-order-store.ts`), read on the next box sweep.
	 */
	"workOrder.filed": {
		/** The project whose hands are ordered. */
		projectId: string;
		/** The ledger row. */
		orderId: string;
	};
	/** A person answered the last question holding an item's value check; the intake assistant drafts it again (REQ-65 BC-3). */
	"intake.answered": {
		projectId: string;
		kind: "requirement" | "feedback";
		itemId: string;
		key: string;
	};
	/** A holder of feedback.approve asked the reporter to verify a resolved item (feedback-triage `verify-ask`). */
	"feedback.verifyAsked": {
		projectId: string;
		feedbackId: string;
		key: string;
		title: string;
		reporter: string;
	};
	/** Reporters are told something about their item: its decline and the reason, the original it merged into, or a message a triager sent. */
	"feedback.reporterTold": {
		projectId: string;
		feedbackId: string;
		/** What the notice is about; the only kinds that reach a reporter. `step` is a move somebody
		 *  else made on their item: triaged, verified on their behalf, or reopened (REQ-34 BC-21). */
		kind: "declined" | "duplicate" | "message" | "verified" | "step";
		/** Reporters with a bell to tell, one notice for all. */
		recipients: string[];
		title: string;
		body: string;
	};
	/** A resolved item was verified, reopened or replied to, which settles any ask to verify it. */
	"feedback.verifySettled": {
		projectId: string;
		feedbackId: string;
		key: string;
		decision: "verified" | "reopened" | "replied";
	};
	/** A release was cut as `version` on its run: its name and summary are owed where nobody gave them (REQ-40 BC-14). */
	"release.cut": {
		projectId: string;
		runId: string;
		version: string;
	};
	/**
	 * The commit a release's version names is known, before anything is deployed from it: a promotion
	 * observed merged, or the commit its cut names (REQ-63 BC-13). Told once per run; null where the
	 * release names no whole commit. The tag `v<version>` is put on it.
	 */
	"release.committed": {
		projectId: string;
		runId: string;
		version: string;
		commit: string | null;
	};
	/**
	 * A release run's ship was stamped: the version is live, carrying `issueIds`; whoever reported
	 * feedback they close is told. Also written alone for an issue a later record ships
	 * (`release-batch/shipped-in.ts`), where nothing moves.
	 */
	"release.shipped": {
		projectId: string;
		runId: string;
		version: string;
		issueIds: string[];
		/**
		 * The act also closed the release run to `completed`, in the ship's own unit: this event is that
		 * move's one report, and the kernel wrote no `run.transitioned` for it (REQ-12 BC-18, ISS-1181).
		 */
		runCompleted?: true;
	};
	/** An admin approved or returned a release run's approval request; the run that asked is told. */
	"release.approvalDecided": {
		projectId: string;
		runId: string;
		approvalId: string;
		decision: "approved" | "returned";
		reason: string | null;
		/** The unproven criteria the approval carried by name, each still owed after the release (ISS-914). */
		carried: { issue: string; n: number; standing: string; why: string }[];
		/** A user's id, or the chat identity's account of a decider declared by it (REQ-90 BC-15). */
		decidedBy: string;
		/** The name the room showed a decider declared by chat identity; absent for a user. */
		decidedByName?: string;
		decidedAt: string;
	};
	/**
	 * A verdict was recorded on an issue criterion against a commit or a running build: what a release page claims
	 * changes for every release carrying the issue whose build is that commit (REQ-40 BC-13). Also
	 * emitted for every fail, on any identity, naming the issue that owns the work in `issueId`: that
	 * issue goes back to `reopen` where it is past its build, never a new issue (REQ-74 BC-3, REQ-45
	 * BC-2). A fail at the requirement is emitted once for each issue tracing the BC, `failed.stays`
	 * saying why one is not sent back (ISS-756).
	 */
	"verdict.recorded": {
		projectId: string;
		issueId: string;
		verdictId: string;
		commitSha: string | null;
		/** The running build a `runtime` verdict was judged on: a release proven on its testing environment counts it (REQ-36 BC-18). */
		runtimeRef?: string | null;
		failed?: VerdictFailed | null;
	};
	/**
	 * The requirement read delivered at `revision`, after a linked issue's move or on a later sweep; its
	 * BA owes the check. Emitted once per revision while the outbox keeps that event: past
	 * `OUTBOX_RETENTION_DAYS` a revision not yet accepted can be emitted again. The person's
	 * notification stays at one per revision (its dedupe key, `notify-requirements.ts`).
	 */
	"requirement.delivered": {
		projectId: string;
		requirementId: string;
		key: string;
		title: string;
		revision: number;
		/** When the move to delivered was written (ISO 8601); the act's one report of it. */
		at: string;
	};
	/** A holder of requirements.approve accepted the delivered revision; the act's one report of its move. */
	"requirement.accepted": {
		projectId: string;
		requirementId: string;
		key: string;
		revision: number;
		acceptedBy: string;
		/** When the accept was written (ISO 8601). */
		at: string;
	};
	/**
	 * A secret slot was given a value through any door (ISS-1348): a variable at one scope, a project
	 * secret (`secret://`), or an integration connection's credential. `slot` names it as the room's
	 * secret asks do (`support_secret_asks.slot_key`); `fingerprint` is the keyed digest the slot's
	 * audit keeps, never the value; `via` says whether a page or a one-time write URL set it, and
	 * `by` the account that set it through a page (null for a write URL, which names none).
	 */
	"secret.slotFilled": {
		projectId: string | null;
		slot: string;
		fingerprint: string;
		via: "page" | "presigned";
		by: string | null;
		at: string;
	};
	/** A personal access token of `userId` was minted, revoked, had its project list changed, or was used (at most once a minute). */
	"credential.tokenChanged": {
		userId: string;
		tokenId: string;
		change: "created" | "revoked" | "used" | "fenced";
		ts: string;
	};
	/** A runner row changed; `data` is what its rooms are told, `runnerRoom` whether the runner's own room is too. */
	"runner.changed": {
		projectId: string;
		runnerId: string;
		event:
			| "runner.created"
			| "runner.updated"
			| "runner.deleted"
			| "runner.status";
		data: RunnerChange;
		runnerRoom: boolean;
	};
	/**
	 * A job moved, told to its project's room — or, for a job of a person's own chat, only to the rooms
	 * of `userIds`, the chat's readers — or its box is asked to stop it (`job.cancel`, the box's room only).
	 */
	"job.changed":
		| {
				projectId: string;
				jobId: string;
				deviceId: string;
				event: "job.cancel";
				data: JobCancel;
		  }
		| {
				projectId: string;
				jobId: string;
				deviceId: string | null;
				event: JobFrameName;
				data: JobChange;
				projectWide: boolean;
				userIds: string[];
		  };
	/**
	 * An agent session was opened or changed status. A project-wide session is told to its project's
	 * room and its box's; a person's own chat only to the rooms of `userIds`, the people who may read it.
	 */
	"session.changed": {
		sessionId: string;
		projectId: string;
		deviceId: string | null;
		event: string;
		extra: Record<string, unknown>;
		projectWide: boolean;
		userIds: string[];
	};
	/** A device's state changed or its owner is told of a login step; told to the owner's room, then the box's. */
	"device.pushed": {
		deviceId: string | null;
		userId: string | null;
		event: string;
		data: Record<string, unknown>;
	};
	/**
	 * A session moved, or its box is sent a frame; told to the project's room (none when null), the
	 * box's, then each of `userIds` — the readers of a person's own chat, whose frames skip the other two.
	 */
	"session.pushed": {
		projectId: string | null;
		deviceId: string | null;
		userIds: string[];
		event: string;
		data: Record<string, unknown>;
	};
	/** An issue read model a project's open views draw changed. */
	"issue.pushed": {
		projectId: string;
		event: "issue.unblockCascade" | "issue.pipelineHealth.changed";
		data: Record<string, unknown>;
	};
	/** A conversation frame, told to each person who could read the room when it was written. */
	"conversation.pushed": {
		conversationId: string;
		userIds: string[];
		event: string;
		data: unknown;
	};
	/**
	 * A person's decision settled through an act no other event reports (ISS-1053): a revision's
	 * accept that re-baselines nothing (one that does is its `requirement.agreed`), a re-pin, a
	 * suggestion's accept or reject, a design re-pin, a contract version's return (its approval is
	 * `contract.versionApproved`),
	 * and every feedback decision (ISS-1131: a triage, a decline, a retarget, as `feedback.<decision>`).
	 * `act` is the Needs you decision act (`needs-you-decisions.ts:DECISION_ACTS`), a suggestion's
	 * withdrawal, which clears one, or a feedback decision, and `subject` the record it settled, by key
	 * or id. Its readers tell the workspace's Activity, so a settled item leaves "waiting on you" without
	 * waiting out the held glance, and the project's open pages, which read it again.
	 */
	"decision.settled": {
		projectId: string;
		act: string;
		subject: string;
	};
}

export type OutboxEventPayload<T extends OutboxEventType> =
	OutboxEventPayloads[T];
