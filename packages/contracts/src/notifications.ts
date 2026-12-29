export const NOTIFICATION_TYPES = [
	"issue_status_changed",
	"mention",
	"pipeline_wedge",
	"invitation_received",
	"intake_pending",
	"schedule_report",
	"issue_stranded",
	"retry_rescue_threshold",
	"ops_alert",
	"channel_document_published",
	"channel_thread_held",
	"channel_gate_pending",
	"contract_version_published",
	"requirement_delivered",
	"requirement_step",
	"feedback_verify_asked",
	"feedback_shipped",
	"feedback_message",
	"feedback_step",
	"status_report",
	"steward_ask",
	"decision_reminder",
	"question_asked",
	"permission_relay_timeout",
	"session_prompt_answered",
	"server_order_waiting",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** What the bell's badge reads for each type: sentence case, the raw value only in its tooltip. */
export const NOTIFICATION_TYPE_LABELS: Record<NotificationType, string> = {
	issue_status_changed: "Status change",
	mention: "Mention",
	pipeline_wedge: "Pipeline stuck",
	invitation_received: "Invitation",
	intake_pending: "Intake",
	schedule_report: "Schedule report",
	issue_stranded: "Stranded",
	retry_rescue_threshold: "Retries",
	ops_alert: "Ops alert",
	channel_document_published: "Channel document",
	channel_thread_held: "Thread held",
	channel_gate_pending: "Approval",
	contract_version_published: "Contract version",
	requirement_delivered: "Delivered",
	requirement_step: "Step change",
	feedback_verify_asked: "Verify the fix",
	feedback_shipped: "Shipped",
	feedback_message: "Feedback update",
	feedback_step: "Step change",
	status_report: "Status report",
	steward_ask: "Steward asks",
	decision_reminder: "Decision waiting",
	question_asked: "Question for you",
	permission_relay_timeout: "Prompt denied",
	session_prompt_answered: "Dialog answered",
	server_order_waiting: "Order waiting",
};

/** What a delivery names, read from the record's references by core, never from its text. */
const NOTIFICATION_SUBJECT_KINDS = [
	"issue",
	"project",
	"status_report",
] as const;
export type NotificationSubjectKind =
	(typeof NOTIFICATION_SUBJECT_KINDS)[number];

export interface NotificationSubject {
	kind: NotificationSubjectKind;
	/** `ISS-12` for an issue, the project's slug for a project or a status report of it. */
	key: string;
	id: string;
}

const NOTIFICATION_KINDS = ["signal", "condition", "task"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

const NOTIFICATION_TIERS = ["page", "ticket", "log"] as const;
export type NotificationTier = (typeof NOTIFICATION_TIERS)[number];

export type NotificationSeverity = "info" | "success" | "warning" | "error";
type NotificationChannel = "bell" | "toast" | "browser";

export interface NotificationTypeContract {
	/** Default severity; an emitter MAY override per-event (e.g.
	 *  `issue_status_changed` derives severity from the `to` status). */
	severity: NotificationSeverity;
	/** Surfaces this type targets. A `log`-tier type targets none: its records are activity. */
	channels: NotificationChannel[];
	/** ISS-1063 — the record kind, declared ONCE. A type that is sometimes an event and
	 *  sometimes a condition is the defect this field closes: 1771 `issue_status_changed`
	 *  rows carried a condition's resolution key while the type is an event. */
	kind: NotificationKind;
	/** ISS-1063 — urgency. A `log` record is activity, delivered to nobody (ISS-1192); `page` and
	 *  `ticket` reach the surfaces `channels` names. */
	tier: NotificationTier;
	/** Prometheus's `for`, counted in evaluations of a PERIODIC detector. */
	pendingEvaluations?: number;
}

/**
 * The channel matrix (ISS-510). Browser is reserved for high-signal types so
 * the OS surface stays quiet. ISS-1192 (`notify-only-to-act`): a type that
 * asks nothing of its reader is `log` and names no surface; it is recorded for
 * the item's history and the project's activity, and rings nobody.
 */
const NOTIFICATION_CONTRACT: Record<
	NotificationType,
	NotificationTypeContract
> = {
	// ISS-863 left one move that rings: `needs_info`, the issue stopped on its reader
	issue_status_changed: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "signal",
		tier: "ticket",
	},
	mention: {
		severity: "info",
		channels: ["bell", "toast", "browser"],
		kind: "signal",
		tier: "ticket",
	},
	pipeline_wedge: {
		severity: "error",
		channels: ["bell", "toast", "browser"],
		kind: "condition",
		tier: "page",
	},
	invitation_received: {
		severity: "warning",
		channels: ["bell", "toast"],
		kind: "task",
		tier: "ticket",
	},
	intake_pending: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "task",
		tier: "ticket",
	},
	// what the owner's own script asked to tell them, or the failed run only they can re-run
	schedule_report: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "signal",
		tier: "ticket",
	},
	issue_stranded: {
		severity: "warning",
		channels: ["bell", "toast", "browser"],
		kind: "condition",
		tier: "ticket",
		pendingEvaluations: 2,
	},
	retry_rescue_threshold: {
		severity: "warning",
		channels: ["bell", "toast", "browser"],
		kind: "condition",
		tier: "ticket",
		pendingEvaluations: 2,
	},
	ops_alert: {
		severity: "warning",
		channels: ["bell", "toast"],
		kind: "condition",
		tier: "ticket",
	},
	channel_document_published: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "signal",
		tier: "ticket",
	},
	channel_thread_held: {
		severity: "warning",
		channels: ["bell", "toast"],
		kind: "condition",
		tier: "ticket",
	},
	channel_gate_pending: {
		severity: "warning",
		channels: ["bell", "toast", "browser"],
		kind: "task",
		tier: "ticket",
	},
	// a version that is not breaking, told to a consumer that adopts it in one act
	contract_version_published: {
		severity: "info",
		channels: ["bell"],
		kind: "signal",
		tier: "ticket",
	},
	requirement_delivered: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "task",
		tier: "ticket",
	},
	requirement_step: {
		severity: "info",
		channels: [],
		kind: "signal",
		tier: "log",
	},
	feedback_verify_asked: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "task",
		tier: "ticket",
	},
	// the release's notice is the ask to confirm the fix (REQ-66 BC-8): it stands until the reporter
	// verifies or reopens, which resolves it as an asked verify is resolved
	feedback_shipped: {
		severity: "success",
		channels: ["bell", "toast"],
		kind: "task",
		tier: "ticket",
	},
	// a person's word to the reporter (a message, a decline, a merge), and, where no person verifies,
	// that the item's work shipped: told, never asked
	feedback_message: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "signal",
		tier: "ticket",
	},
	// a move somebody else made on the reporter's item (triaged, verified, reopened): activity
	feedback_step: {
		severity: "info",
		channels: [],
		kind: "signal",
		tier: "log",
	},
	status_report: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "signal",
		tier: "ticket",
	},
	/** The steward asks the holders of an act the project's master may not take, such as a release approval (ISS-607). */
	steward_ask: {
		severity: "warning",
		channels: ["bell", "toast"],
		kind: "task",
		tier: "ticket",
	},
	/** An owed decision unanswered for 3 days, and on day 14 the agent's defer-or-drop proposal (REQ-68 BC-8). */
	decision_reminder: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "signal",
		tier: "ticket",
	},
	/**
	 * A question a step asks one person: a requirement's author, a feedback item's reporter (REQ-34
	 * BC-21, ISS-456). It stands until the question is answered or voided, which resolves it.
	 */
	question_asked: {
		severity: "info",
		channels: ["bell", "toast"],
		kind: "task",
		tier: "ticket",
	},
	/**
	 * A permission prompt a resident session raised was relayed for a person to allow or deny, nobody
	 * answered within the box's bound, and the box denied the call (ISS-1268 B3): never a silent wait.
	 */
	permission_relay_timeout: {
		severity: "warning",
		channels: ["bell", "toast"],
		kind: "signal",
		tier: "ticket",
	},
	/**
	 * A dialog the runner read on a resident session and answered itself within one watcher cycle:
	 * one that slipped past the permission relay, or a startup dialog (ISS-1268 C2).
	 */
	session_prompt_answered: {
		severity: "warning",
		channels: ["bell", "toast"],
		kind: "signal",
		tier: "ticket",
	},
	// REQ-160 BC-1..3: a server order waits on its approvers; told twice at most, and a case's ask
	server_order_waiting: {
		severity: "warning",
		channels: ["bell", "toast", "browser"],
		kind: "signal",
		tier: "ticket",
	},
};

/** A type's kind, tier, default severity and channels: the one declaration core and web both read. */
export function notificationContractOf(
	type: NotificationType,
): NotificationTypeContract {
	return NOTIFICATION_CONTRACT[type];
}

/** Channels a type targets; a type the contract does not name goes to the bell only. */
export function channelsFor(type: string): NotificationChannel[] {
	return NOTIFICATION_CONTRACT[type as NotificationType]?.channels ?? ["bell"];
}

export const NOTIFICATION_REFUSAL_CODES = [
	"NOTIFICATION_REFUSED",
	"CONDITION_STILL_TRUE",
] as const;
export type NotificationRefusalCode =
	(typeof NOTIFICATION_REFUSAL_CODES)[number];

/** The resolution key of an issue's stranded condition: raised by the pipeline sweep, resolved by any move but to needs_info. */
export function strandedResolutionKey(issueId: string): string {
	return `issue:${issueId}:stranded`;
}

/** The resolution key of an issue's owed-close condition, resolved once the issue reaches a terminal status. */
export function owedCloseResolutionKey(issueId: string): string {
	return `issue:${issueId}:owed-close`;
}

/** The resolution key of the notice a question asked its person: its answer or its void resolves it. */
export function questionAskedResolutionKey(questionId: string): string {
	return `question:${questionId}:asked`;
}

/** The dedupe key of the notice that a shipped release told one feedback item's reporter, once per item and release. */
export function feedbackShippedKey(feedbackId: string, runId: string): string {
	return `feedback-shipped:${feedbackId}:${runId}`;
}

/** The prefix every such notice of one item shares: what the feedback page reads "Reporter told" from. */
export function feedbackShippedPrefix(feedbackId: string): string {
	return `feedback-shipped:${feedbackId}:`;
}

/** The dedupe key of one recipient's notice of one period of a status-report schedule: told once per (schedule, period, recipient). */
export function statusReportNoticeKey(
	scheduleId: string,
	period: string,
	userId: string,
): string {
	return `status-report:${scheduleId}:${period}:${userId}`;
}
