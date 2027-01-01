// Every module's non-422 refusal codes in one table, read by both doors of core.

import { ACTING_SECRET_REFUSAL_STATUSES } from "./acting-secrets.js";
import { AGENT_SESSION_REFUSAL_STATUSES } from "./agent-sessions.js";
import { AGREEMENT_REFUSAL_STATUSES } from "./agreements.js";
import { ATTACHMENT_REFUSAL_STATUSES } from "./attachments.js";
import { AUTH_REFUSAL_STATUSES } from "./auth.js";
import { BODY_REFUSAL_STATUSES } from "./body.js";
import { BOX_REFUSAL_STATUSES } from "./boxes.js";
import { CASE_REFUSAL_STATUSES } from "./cases.js";
import { CHAT_PROPOSAL_REFUSAL_STATUSES } from "./chat-proposals.js";
import { CHECK_RUN_REFUSAL_STATUSES } from "./check-runs.js";
import { SCHEDULE_REFUSAL_STATUSES } from "./schedules.js";
import { CHECKLIST_REFUSAL_STATUSES } from "./checklists.js";
import { CLIENT_SEAT_REFUSAL_STATUSES } from "./client-seat.js";
import { TREE_REFUSAL_STATUSES } from "./conversation-tree.js";
import { CONVERSATION_REFUSAL_STATUSES } from "./conversations.js";
import { DEVICE_REFUSAL_STATUSES } from "./devices.js";
import { DOOR_REPORT_REFUSAL_STATUSES } from "./door-use.js";
import { ECOSYSTEM_REFUSAL_STATUSES } from "./ecosystem.js";
import { FAST_LANE_REFUSAL_STATUSES } from "./fast-lane.js";
import { FEEDBACK_REFUSAL_STATUSES } from "./feedback.js";
import { FEEDBACK_SERVER_KEY_REFUSAL_STATUSES } from "./feedback-server-keys.js";
import { FORGE_FEEDBACK_REFUSAL_STATUSES } from "./forge-feedback.js";
import { GIT_REFUSAL_STATUSES } from "./git.js";
import { INSTANCE_SETTINGS_REFUSAL_STATUSES } from "./instance-settings.js";
import { INTAKE_REFUSAL_STATUSES } from "./intake-drafts.js";
import { INTEGRATION_REFUSAL_STATUSES } from "./integrations.js";
import { INVITATION_REFUSAL_STATUSES } from "./invitations.js";
import { ISSUE_DESIGN_REFUSAL_STATUSES } from "./issue-design.js";
import { ISSUE_TRANSITION_REFUSAL_STATUSES } from "./issue-machine.js";
import {
	ISSUE_CREATE_REFUSAL_STATUSES,
	ISSUE_TAKE_REFUSAL_STATUSES,
	ISSUE_UPDATE_REFUSAL_STATUSES,
} from "./issues.js";
import { KNOWLEDGE_REFUSAL_STATUSES } from "./knowledge.js";
import { LESSON_REFUSAL_STATUSES } from "./lessons.js";
import { MCP_AUTH_REFUSAL_STATUSES } from "./mcp-auth.js";
import { MCP_DOOR_REFUSAL_STATUSES } from "./mcp-tools.js";
import { MEMORY_REFUSAL_STATUSES } from "./memory.js";
import { MONITORING_REFUSAL_STATUSES } from "./monitoring.js";
import { ORG_SECRET_REFUSAL_STATUSES } from "./org-secrets.js";
import { ORG_REFUSAL_STATUSES } from "./orgs.js";
import { PATTERN_REFUSAL_STATUSES } from "./patterns.js";
import { PIPELINE_REFUSAL_STATUSES } from "./pipeline.js";
import { PLUGIN_VERSION_REFUSAL_STATUSES } from "./plugin-version.js";
import { PLUGIN_ARCHIVE_REFUSAL_STATUSES } from "./plugins.js";
import { ROOM_REFUSAL_STATUSES } from "./poc-room.js";
import { PREVIEW_REFUSAL_STATUSES } from "./preview.js";
import { PRODUCT_STATE_REFUSAL_STATUSES } from "./product-state.js";
import { PROJECT_CONFIG_REFUSAL_STATUSES } from "./project-config.js";
import { PROJECT_REFUSAL_STATUSES } from "./projects.js";
import { QUESTION_REFUSAL_STATUSES } from "./questions.js";
import { RECORD_EVENT_REFUSAL_STATUSES } from "./record-events.js";
import type { RefusalStatus } from "./refusal.js";
import { RELEASE_PAGE_REFUSAL_STATUSES } from "./release-page.js";
import { RELEASE_REFUSAL_STATUSES } from "./releases.js";
import { EXECUTION_REFUSAL_STATUSES } from "./report-executions.js";
import { REPORT_REFUSAL_STATUSES } from "./report-queries.js";
import { RECORDING_REFUSAL_STATUSES } from "./reproduce.js";
import { REQUIREMENT_REFUSAL_STATUSES } from "./requirements.js";
import { ROOM_INCIDENT_REFUSAL_STATUSES } from "./room-incidents.js";
import { SECURITY_REFUSAL_STATUSES } from "./security.js";
import { SERVER_REFUSAL_STATUSES } from "./servers.js";
import { SHARE_REFUSAL_STATUSES } from "./shares.js";
import { STATE_MACHINE_REFUSAL_STATUSES } from "./state-machine.js";
import { STATUS_REPORT_REFUSAL_STATUSES } from "./status-reports.js";
import { STEWARD_REFUSAL_STATUSES } from "./steward.js";
import { STORE_TRACK_REFUSAL_STATUSES } from "./store-tracks.js";
import { SUGGESTION_REFUSAL_STATUSES } from "./suggestions.js";
import { SUPPORT_REFUSAL_STATUSES } from "./support.js";
import { TEACHING_REFUSAL_STATUSES } from "./teaching.js";
import { TIER_REFUSAL_STATUSES } from "./tiers.js";
import { VARIABLE_REFUSAL_STATUSES } from "./variables.js";
import { WHATS_NEW_REFUSAL_STATUSES } from "./whats-new.js";
import { WIDGET_REFUSAL_STATUSES } from "./widget.js";
import { DESIGN_REFUSAL_STATUSES } from "./workflows.js";

/** The request-shape answer core builds from a failed validator. */
const REQUEST_REFUSAL_STATUSES = { BAD_REQUEST: 400 } as const;

const DECLARED: ReadonlyArray<
	Readonly<Record<string, Exclude<RefusalStatus, 422>>>
> = [
	REQUEST_REFUSAL_STATUSES,
	ACTING_SECRET_REFUSAL_STATUSES,
	AGENT_SESSION_REFUSAL_STATUSES,
	AGREEMENT_REFUSAL_STATUSES,
	ATTACHMENT_REFUSAL_STATUSES,
	AUTH_REFUSAL_STATUSES,
	BODY_REFUSAL_STATUSES,
	CHAT_PROPOSAL_REFUSAL_STATUSES,
	CHECK_RUN_REFUSAL_STATUSES,
	SCHEDULE_REFUSAL_STATUSES,
	CHECKLIST_REFUSAL_STATUSES,
	CONVERSATION_REFUSAL_STATUSES,
	TREE_REFUSAL_STATUSES,
	ROOM_INCIDENT_REFUSAL_STATUSES,
	DEVICE_REFUSAL_STATUSES,
	DOOR_REPORT_REFUSAL_STATUSES,
	ECOSYSTEM_REFUSAL_STATUSES,
	FAST_LANE_REFUSAL_STATUSES,
	FEEDBACK_REFUSAL_STATUSES,
	FEEDBACK_SERVER_KEY_REFUSAL_STATUSES,
	FORGE_FEEDBACK_REFUSAL_STATUSES,
	INSTANCE_SETTINGS_REFUSAL_STATUSES,
	INTAKE_REFUSAL_STATUSES,
	INTEGRATION_REFUSAL_STATUSES,
	INVITATION_REFUSAL_STATUSES,
	GIT_REFUSAL_STATUSES,
	ISSUE_TRANSITION_REFUSAL_STATUSES,
	ISSUE_CREATE_REFUSAL_STATUSES,
	ISSUE_TAKE_REFUSAL_STATUSES,
	ISSUE_UPDATE_REFUSAL_STATUSES,
	ISSUE_DESIGN_REFUSAL_STATUSES,
	MCP_AUTH_REFUSAL_STATUSES,
	MCP_DOOR_REFUSAL_STATUSES,
	LESSON_REFUSAL_STATUSES,
	KNOWLEDGE_REFUSAL_STATUSES,
	MEMORY_REFUSAL_STATUSES,
	MONITORING_REFUSAL_STATUSES,
	SECURITY_REFUSAL_STATUSES,
	PATTERN_REFUSAL_STATUSES,
	PIPELINE_REFUSAL_STATUSES,
	PLUGIN_VERSION_REFUSAL_STATUSES,
	PLUGIN_ARCHIVE_REFUSAL_STATUSES,
	PREVIEW_REFUSAL_STATUSES,
	BOX_REFUSAL_STATUSES,
	CASE_REFUSAL_STATUSES,
	RECORDING_REFUSAL_STATUSES,
	RECORD_EVENT_REFUSAL_STATUSES,
	ROOM_REFUSAL_STATUSES,
	PRODUCT_STATE_REFUSAL_STATUSES,
	ORG_SECRET_REFUSAL_STATUSES,
	PROJECT_CONFIG_REFUSAL_STATUSES,
	ORG_REFUSAL_STATUSES,
	PROJECT_REFUSAL_STATUSES,
	QUESTION_REFUSAL_STATUSES,
	RELEASE_REFUSAL_STATUSES,
	RELEASE_PAGE_REFUSAL_STATUSES,
	EXECUTION_REFUSAL_STATUSES,
	REPORT_REFUSAL_STATUSES,
	REQUIREMENT_REFUSAL_STATUSES,
	SERVER_REFUSAL_STATUSES,
	SHARE_REFUSAL_STATUSES,
	STATE_MACHINE_REFUSAL_STATUSES,
	STEWARD_REFUSAL_STATUSES,
	STORE_TRACK_REFUSAL_STATUSES,
	SUPPORT_REFUSAL_STATUSES,
	TEACHING_REFUSAL_STATUSES,
	STATUS_REPORT_REFUSAL_STATUSES,
	SUGGESTION_REFUSAL_STATUSES,
	DESIGN_REFUSAL_STATUSES,
	TIER_REFUSAL_STATUSES,
	VARIABLE_REFUSAL_STATUSES,
	WHATS_NEW_REFUSAL_STATUSES,
	CLIENT_SEAT_REFUSAL_STATUSES,
	WIDGET_REFUSAL_STATUSES,
];

function collect(): ReadonlyMap<string, Exclude<RefusalStatus, 422>> {
	const out = new Map<string, Exclude<RefusalStatus, 422>>();
	for (const table of DECLARED) {
		for (const [code, status] of Object.entries(table)) {
			const held = out.get(code);
			if (held !== undefined && held !== status) {
				throw new Error(
					`refusal code ${code} is declared ${held} in one module and ${status} in another`,
				);
			}
			out.set(code, status);
		}
	}
	return out;
}

const REFUSAL_STATUS = collect();

/** The status a refusal code answers: as declared, 403 for any `_FORBIDDEN` code, else 422. */
export function refusalStatusOf(code: string): RefusalStatus {
	return REFUSAL_STATUS.get(code) ?? (code.endsWith("_FORBIDDEN") ? 403 : 422);
}
