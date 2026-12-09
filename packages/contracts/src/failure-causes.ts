export const FAILURE_CAUSES = [
	/** org/account monthly spend cap. 4,412 jobs/60d; 7 of the 8 ISS-871 sessions. */
	"provider_spend_cap",
	/** weekly / session / 5-hour usage window. 153 jobs/60d; 20 sessions all-time. */
	"provider_usage_limit",
	/** "Your organization has disabled Claude subscription access". 283 jobs/60d. */
	"provider_subscription_disabled",
	/** OAuth expired, "Not logged in · Please run /login". 2,503 jobs/60d. */
	"provider_auth_expired",
	/** 429/5xx/529, connection closed or stalled mid-response. 54 jobs/60d. */
	"provider_overloaded",
	/** provider rejected the request itself — unrecognized model, content policy.
	 *  2 jobs/60d, one of them session 1a950b18 (`[claude-code:unrecognized_model]`). */
	"provider_refused_request",
	/** the CLI spawned and died before doing anything — MCP init failed, missing
	 *  MCP config, temp dir owned by another uid, or the ISS-450 startup-death
	 *  signal (≤3 messages, no tool use). 120 jobs/90d, 88 of them the latter. */
	"agent_startup_failed",
	/** zero turns because the skill never reached the device. 72 jobs/60d (`[NO_WORK]`). */
	"agent_skill_missing",
	/** exited before emitting a result event. 1,249 jobs/90d — 18 as `[NO_RESULT_*]`
	 *  and 1,231 in the runner's older wording, `Agent completed with errors`. */
	"agent_exited_without_result",
	/** killed by a signal. 1 job/60d (`[SIGNAL_KILLED]`). */
	"agent_killed",
	/** a room session lost its forge server mid-session, so its turn could not act (the runner's
	 *  `[MCP_DISCONNECTED]`, ISS-1665). The session is closed and the waiting messages go to a fresh one. */
	"agent_forge_disconnected",
	/** a job pane stopped on a question only a person can answer, and nothing on
	 *  the box answers one (the runner's `job_exit::STOPPED_ON_A_QUESTION`). Three
	 *  attempts of one release on dev, 2026-10-05, each read as a startup death. */
	"agent_stopped_on_question",
	/** the chat lane's skill-sync race. Writer: agent-sessions/routes.ts. */
	"skill_not_synced",
	/** repo_path / work_tree / origin_remote preflight. 1,073 jobs/60d. */
	"workspace_preflight_failed",
	/** ENOSPC. 57 jobs/60d. */
	"workspace_disk_full",
	/** a sibling job held the runner's repo root past `REPO_LOCK_WAIT`. Writer:
	 *  runner `daemon/dispatch.rs` (`repo_lock_timeout`); 7 rows in 30 minutes on
	 *  forge-vm 2026-09-05, all read `unclassified` before ISS-920. */
	"repo_root_contention",
	"box_session_saturated",
	/** dispatch never delivered or never claimed. 54 jobs/60d. */
	"runner_unreachable",
	/** duplex send/ack/checkpoint failure (RFC 0003). Writer: pipeline/failure-classifier.ts. */
	"duplex_channel_failed",
	/** the session died without the job reporting. 160 jobs/60d. */
	"session_lost",
	/** heartbeat hop reaped it. 91 sessions all-time. */
	"heartbeat_timeout",
	/** nobody picked it up. 20 sessions all-time. */
	"queue_timeout",
	"turn_never_reported",
	/** the ack hop reaped it. 7 sessions all-time. */
	"no_client_ack",
	/** the device's binding to the project names no checkout, so the turn was never handed over.
	 *  Writers: conversations/conversation-agent.ts, assistant/chat-room/escalation.ts. */
	"checkout_unbound",
	/** the asker's turn credential could not be minted, so the turn was never handed over. */
	"credential_mint_failed",
	/** a job pane's own credential was refused by its own project (a token fenced to other
	 *  projects, or one core no longer takes), so nothing it did could be recorded and a retry on the
	 *  same box is refused the same way. Writer: the runner (`job_exit::CREDENTIAL_REFUSED`);
	 *  23 sidcorp-mail release jobs on sid-xeon-1-dev, 2026-10-28, each retried as silence. */
	"credential_refused",
	/** a file the turn carries could not be copied onto its session, so it was not dispatched
	 *  rather than answered without it. */
	"attachment_unreadable",
	/** a chat door's turn was refused `BOX_CANNOT_CONFINE_CHAT` because the box that would take it
	 *  cannot run it confined, so nothing ran. Writer: conversations/conversation-agent.ts. */
	"box_cannot_confine_chat",
	/** handing the turn to its box threw for any other reason. */
	"dispatch_failed",
	/** project monthly budget. Writer: jobs/dispatcher.ts. */
	"forge_budget_exhausted",
	/** the runner cannot run this job type. 21 jobs all-time. */
	"runner_unsupported_type",
	/** a resume attempt failed, incl. the CLI having no such conversation to
	 *  resume. Writer: jobs/lifecycle-routes.ts; 10 jobs/90d from the CLI side. */
	"resume_failed",
	/** duplex residency window elapsed. Writer: jobs/park-deadline.ts. */
	"residency_expired",
	/** a processless park hit the deadline its asker set and nobody answered.
	 *  Writer: jobs/park-deadline.ts (ISS-964 criterion 34); the days waited are
	 *  on the question's `ended_reason`, not here. */
	"park_unanswered",
	/** a schedule run produced no evidence. Writer: agent-sessions/schedule-evidence.ts. */
	"audit_ran_blind",
	/** a schedule run would have acted as someone it may not act as — the owner lost their role or
	 *  is gone, or no free box can carry their token — so it never started. The refusal's code
	 *  leads `failure_detail`. Writer: schedules/scheduled-session.ts (ISS-30). */
	"session_authority_refused",
	/** the I1 trigger reaped an active child under a terminal run. 101 sessions. */
	"orphan_under_terminal_run",
	/** run cancelled. 19 sessions, 98 jobs. */
	"pipeline_cancelled",
	/** run completed while a child was still active. 15 sessions, 172 jobs. */
	"pipeline_completed",
	/** run failed while a child was still active. 3 jobs. */
	"pipeline_failed",
	/** a migration swept a zombie row. 23 sessions. */
	"migration_zombie_cleanup",
	/** an operator cleared a stale chat/schedule session by hand. 16 sessions. */
	"manual_ops_stale_chat_schedule",
	/** a person cancelled it. 7 sessions. */
	"user_cancelled",
	/** a release run closed `completed` with nothing recording it shipped. Writer:
	 *  pipeline/runs-cascade.ts:unshippedReleaseCause, on the run's own `metadata.failure`. */
	"release_not_shipped",
	/** a release run cancelled with no abort recording who ended it or why. Writer:
	 *  pipeline/runs-cascade.ts:unshippedReleaseCause; run 1417a8d3 (0.4.0-dev.698) read
	 *  `unclassified` over it on forge-dev, 2026-11-17. */
	"release_cancelled_without_abort",
	/** nothing matched. First-class and counted, never a silent fallback. */
	"unclassified",
] as const;

export type FailureCause = (typeof FAILURE_CAUSES)[number];

const CAUSE_SET: ReadonlySet<string> = new Set(FAILURE_CAUSES);

export function resolveFailureCause(
	raw: string | null | undefined,
): FailureCause {
	if (!raw) return "unclassified";
	if (CAUSE_SET.has(raw)) return raw as FailureCause;
	return "unclassified";
}

export type FailureCausePresentation = "cleanup" | "swept" | "failure";

export const FAILURE_CAUSE_PRESENTATION: Record<
	FailureCause,
	FailureCausePresentation
> = {
	provider_spend_cap: "failure",
	provider_usage_limit: "failure",
	provider_subscription_disabled: "failure",
	provider_auth_expired: "failure",
	provider_overloaded: "failure",
	provider_refused_request: "failure",
	agent_startup_failed: "failure",
	agent_skill_missing: "failure",
	agent_exited_without_result: "failure",
	agent_killed: "failure",
	agent_forge_disconnected: "failure",
	agent_stopped_on_question: "failure",
	skill_not_synced: "failure",
	workspace_preflight_failed: "failure",
	workspace_disk_full: "failure",
	repo_root_contention: "failure",
	box_session_saturated: "failure",
	runner_unreachable: "failure",
	duplex_channel_failed: "failure",
	session_lost: "failure",
	heartbeat_timeout: "swept",
	queue_timeout: "swept",
	turn_never_reported: "failure",
	no_client_ack: "swept",
	checkout_unbound: "failure",
	credential_mint_failed: "failure",
	credential_refused: "failure",
	attachment_unreadable: "failure",
	box_cannot_confine_chat: "failure",
	dispatch_failed: "failure",
	forge_budget_exhausted: "swept",
	runner_unsupported_type: "failure",
	resume_failed: "failure",
	residency_expired: "swept",
	park_unanswered: "swept",
	audit_ran_blind: "failure",
	session_authority_refused: "failure",
	orphan_under_terminal_run: "cleanup",
	pipeline_cancelled: "cleanup",
	pipeline_completed: "cleanup",
	pipeline_failed: "cleanup",
	migration_zombie_cleanup: "cleanup",
	manual_ops_stale_chat_schedule: "cleanup",
	user_cancelled: "swept",
	release_not_shipped: "failure",
	release_cancelled_without_abort: "failure",
	unclassified: "failure",
};

const LEGACY_NEUTRAL_REASON_NAMES = [
	"issue_busy",
	"waiting_on_dep",
	"project_full",
	"runner_full",
	"no_worker_online",
	"stale_trigger",
	"staged_lane_removed",
] as const;

export type LegacyNeutralReason = (typeof LEGACY_NEUTRAL_REASON_NAMES)[number];

export const LEGACY_NEUTRAL_REASONS: ReadonlySet<string> = new Set(
	LEGACY_NEUTRAL_REASON_NAMES,
);
