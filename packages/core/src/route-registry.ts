// The one route-mount registry: every module's routers, mounted in the order Hono matches them, which is load-bearing: a router's `use('*')` gates every later one.
import type { Hono } from 'hono';
import { orgActivityRoutes } from './activity/routes.js';
import { adminAggregateRoutes, adminAlertRoutes, adminRoutes } from './admin/routes.js';
import {
  agentSessionAttachmentRoutes,
  agentSessionProjectReadRoutes,
  agentSessionRoutes,
} from './agent-sessions/routes.js';
import { agreementRoutes } from './agreements/routes.js';
import { publishedContractRoutes } from './api-contract/routes.js';
import { baDoorRoutes, conversationRoutes, speakerLinkProjectRoutes } from './assistant/routes.js';
import {
  authRoutes,
  demoRoutes,
  loginRoutes,
  logoutRoutes,
  meRoutes,
  oauthRoutes,
  reauthRoutes,
  refreshRoutes,
  verifyRoutes,
} from './auth/routes.js';
import { automationRoutes } from './automation/routes.js';
import { boxRoutes, projectBoxRoutes } from './boxes/routes.js';
import { caseRoutes } from './cases/index.js';
import { cleanupIssueRoutes, cleanupProjectRoutes } from './cleanup/index.js';
import {
  commentRoutes,
  entityCommentRoutes,
  registerIssueCommentRoutes,
} from './comments/routes.js';
import {
  AUTHORIZATION_SERVER_PATH,
  mcpOauthMetadataRoutes,
  PROTECTED_RESOURCE_PATH,
} from './credentials/mcp-oauth-metadata.js';
import { mcpOauthRoutes } from './credentials/mcp-oauth-routes.js';
import { patRoutes } from './credentials/pat-routes.js';
import { developmentOverviewRoutes, needsYouRoutes } from './development/routes.js';
import {
  deviceAuthRoutes,
  deviceLoginRoutes,
  deviceMcpServerRoutes,
  deviceOrgRoutes,
  deviceOwnerRoutes,
  devicePoolRoutes,
  installRoutes,
  PUBLIC_INSTALL_PATHS,
  projectDeviceRoutes,
} from './devices/routes.js';
import { ecosystemJsonSchemas } from './ecosystem/index.js';
import {
  busRoutes,
  channelProjectRoutes,
  contractRoutes,
  contractStandingRoutes,
  contractWaitRoutes,
  ecosystemProjectRoutes,
  ecosystemRoutes,
  linkProjectRoutes,
  membershipRoutes,
} from './ecosystem/routes.js';
import { issueLaneRoutes } from './fast-lane/routes.js';
import {
  feedbackChecklistRoutes,
  feedbackRoutes,
  feedbackServerKeyDoor,
  feedbackServerKeyRoutes,
} from './feedback/routes.js';
import { findRoutes } from './find/routes.js';
import { forecastRoutes } from './forecast/index.js';
import {
  agentReportsRetiredRoutes,
  forgeFeedbackAdminRoutes,
  forgeFeedbackRoutes,
} from './forge-door/index.js';
import { guideRoutes } from './guides/routes.js';
import { projectHealthRoutes, publicHealthRoutes } from './health/index.js';
import { instanceSettingsRoutes, pluginArchiveRoutes } from './instance-settings/index.js';
import { intakeRoutes } from './intake/routes.js';
import {
  deviceGitCredentialRoutes,
  githubAppRoutes,
  githubCallbackRoutes,
  githubConnectRoutes,
  gitRelayRoutes,
  integrationConnectionsRoutes,
  integrationsRoutes,
  issueMergePullRequestRoutes,
  mcpRelayRoutes,
  webhookInboundRoutes,
} from './integration-door/index.js';
import {
  attachmentRoutes,
  bodyRoutes,
  issueActivityRoutes,
  issueAttachmentRoutes,
  issueCheckRunRoutes,
  issueCriteriaRoutes,
  issueDependencyRoutes,
  issueDesignRoutes,
  issueExtrasRoutes,
  issueGraphRoutes,
  issueMergeRoutes,
  issuePatternRoutes,
  issueProjectRoutes,
  issueRoutes,
  issueStandingRoutes,
  projectActivityRoutes,
  searchRoutes,
  transitionRoutes,
} from './issues/routes.js';
import {
  jobEventsListRoutes,
  jobEventsRoutes,
  jobLifecycleDeviceRoutes,
  jobLifecycleUserRoutes,
  jobProjectRoutes,
  jobRoutes,
} from './jobs/routes.js';
import { knowledgeRoutes, orgKnowledgeRoutes, teachingRoutes } from './knowledge/routes.js';
import { labelProjectRoutes, labelRoutes } from './labels/routes.js';
import { lessonRoutes } from './lessons/index.js';
import { deviceMasterRoutes, masterStandingRoutes } from './masters/routes.js';
import { mcpHandler, mcpMethodNotAllowed, mcpRequestClass } from './mcp/index.js';
import { meAttentionRoutes, mePulseRoutes } from './me/index.js';
import { memoryListRoutes, memorySearchRoutes, memoryWriteRoutes } from './memory/routes.js';
import { projectMetricsRoutes } from './metrics/routes.js';
import type { RequestIdVars } from './middleware/request-id.js';
import { requirePat } from './middleware/require-pat.js';
import { mockupRoutes } from './mockups/routes.js';
import { monitoringDoorRoutes, projectMonitoringRoutes } from './monitoring/index.js';
import {
  BODY_PREVIEW_NEEDS_NO_PERMISSION,
  CONTRACT_IS_PUBLIC,
  DISCOVERY_IS_PUBLIC,
  declareCredentialRoutes,
  declareInstallRoutes,
  OUTBOX_IS_INSTANCE_ADMIN,
} from './mounted-declarations.js';
import { notificationVolumeRoutes } from './notifications/index.js';
import { notificationRoutes } from './notifications/routes.js';
import { onboardingRoutes } from './onboarding/routes.js';
import { orgInvitationRoutes, orgRoutes } from './orgs/routes.js';
import { outboxAdminRoutes } from './outbox/routes.js';
import { requiresNoPermission } from './permissions/index.js';
import {
  phaseRoutes,
  pipelineAnalyticsRoutes,
  pipelineRunProjectRoutes,
  pipelineRunReadRoutes,
  pipelineRunRoutes,
  stepHandoffRoutes,
} from './pipeline/routes.js';
import { preferenceRoutes, productStateRoutes } from './preferences/routes.js';
import {
  issuePreviewRoutes,
  previewRoutes,
  projectPreviewRoutes,
  projectRoomRoutes,
  recordingRoutes,
  roomRoutes,
} from './previews/routes.js';
import { meHomeRoutes } from './product-progress/index.js';
import {
  contentLanguageRoutes,
  environmentStateRoutes,
  jobTestingSecretsRoutes,
  jobVariableRoutes,
  orgSecretRoutes,
  projectConfigRoutes,
  projectConfigSchemaRoutes,
  projectSecretRoutes,
  reviewRunRoutes,
  variableRoutes,
} from './project-config/routes.js';
import { projectStatusRoutes } from './project-status/routes.js';
import {
  invitationRoutes,
  masterCharterRoutes,
  memberRoutes,
  projectRoutes,
} from './projects/routes.js';
import { questionnaireRoutes } from './questionnaires/routes.js';
import { questionRoutes } from './questions/routes.js';
import { referenceSourceRoutes } from './references/routes.js';
import { releaseBatchRoutes } from './release-batch/routes.js';
import { releasePageRoutes } from './release-page/routes.js';
import { reportQueryRoutes } from './report-queries/routes.js';
import { reportRoutes } from './reports/routes.js';
import { issueRequirementRoutes, requirementRoutes } from './requirements/routes.js';
import { mcpMessageBody, mcpNoBody, rootRoutes } from './root-routes.js';
import { runContextRoutes } from './run-context/routes.js';
import { projectRunnerRoutes, runnerLoadRoutes, runnerRoutes } from './runners/routes.js';
import { projectSnapshotRoutes, runStandingRoutes } from './runs/routes.js';
import { scheduleRoutes } from './schedules/routes.js';
import { projectSecurityRoutes } from './security/index.js';
import { projectServerRoutes } from './servers/routes.js';
import { projectShareRoutes, shareOpenRoutes } from './shares/routes.js';
import { deviceSkillRoutes, skillCrudRoutes, skillStudioRoutes } from './skills/routes.js';
import { standingRoutes } from './standing/routes.js';
import { statusReportRoutes } from './status-reports/routes.js';
import { stewardRoutes } from './steward/index.js';
import { stewardNoteRoutes } from './steward-notes/routes.js';
import { suggestionRoutes } from './suggestions/routes.js';
import { mountSupportDoors } from './support/index.js';
import { uploadRoutes } from './uploads/routes.js';
import { hostTheWeb } from './web-host/index.js';
import { clientSeatGrantRoutes, clientSeatRoutes } from './client-seat/index.js';
import { whatsNewRoutes } from './whats-new/routes.js';
import { widgetFrameAncestors } from './widget/index.js';
import { widgetRoutes } from './widget/routes.js';
import { workflowJsonSchemas } from './workflows/index.js';
import {
  issueRequirementDesignRoutes,
  workflowRoutes,
  workflowTemplateCatalogueRoutes,
} from './workflows/routes.js';

// The issue router serves its comments too; the comments module adds them here, once, at load.
registerIssueCommentRoutes(issueRoutes);
export function mountRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  // the widget's frame page answers with its binding's frame-ancestors, the boundary on embedding
  hostTheWeb(app, { widgetFrameAncestors });
  mountPublicDoors(app);
  mountAccountRoutes(app);
  mountProjectDocumentRoutes(app);
  mountEcosystemRoutes(app);
  mountProjectAndOrgRoutes(app);
  mountProjectWorkRoutes(app);
  mountIssueAndJobRoutes(app);
  mountAgentRoutes(app);
  mountAdminAndDeviceRoutes(app);
  mountRemainingRoutes(app);
}
/** The unauthenticated surfaces: health, the MCP endpoint and how to sign in to it, install, guides, the published API and tool contracts, the build's trace, the feedback widget, the monitoring doors (each by its own bearer) and the root. */
function mountPublicDoors(app: Hono<{ Variables: RequestIdVars }>): void {
  // a product server's feedback key, first; no router gates past its own routes since ISS-925
  app.route('/api/projects', feedbackServerKeyDoor);
  for (const at of ['/', '/api']) app.route(at, publicHealthRoutes);
  // an MCP client that reaches /mcp with no token is pointed here to sign in through the browser
  for (const path of [
    PROTECTED_RESOURCE_PATH,
    `${PROTECTED_RESOURCE_PATH}/mcp`,
    AUTHORIZATION_SERVER_PATH,
  ]) {
    app.use(path, DISCOVERY_IS_PUBLIC);
  }
  app.route('/', mcpOauthMetadataRoutes);
  app.use('/mcp', mcpRequestClass(), requirePat());
  app.post(
    '/mcp',
    requiresNoPermission(
      'the PAT admits the caller to the door; each tool action declares its own permission, which enforceDeclared checks before it runs',
    ),
    mcpMessageBody,
    mcpHandler,
  );
  app.on(
    ['GET', 'DELETE'],
    '/mcp',
    requiresNoPermission(
      'the PAT admits the caller, and the answer is a 405 naming POST; it reads and writes nothing',
    ),
    mcpNoBody,
    mcpMethodNotAllowed,
  );
  // install routes reach nothing else (.arch.json install-is-pure): their query validator is here
  declareInstallRoutes(app, PUBLIC_INSTALL_PATHS);
  for (const at of ['/', '/api']) app.route(at, installRoutes);
  app.route('/api', pluginArchiveRoutes);
  for (const at of ['/', '/api']) app.route(at, guideRoutes);
  for (const path of ['/api/openapi.json', '/api/mcp-tools.json'])
    app.use(path, CONTRACT_IS_PUBLIC);
  app.route('/api', publishedContractRoutes());
  // a client site's visitor, never a Forge user: the site key, the session token or the status link
  app.route('/api/widget', widgetRoutes);
  app.route('/api/monitoring', monitoringDoorRoutes);
  app.route('/', rootRoutes);
}

/** Sign-in, the caller's own account, and project reads mounted ahead of the project router. */
function mountAccountRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/auth', authRoutes);
  app.route('/api/auth', loginRoutes);
  app.route('/api/auth', demoRoutes);
  app.route('/api/auth', refreshRoutes);
  app.route('/api/auth', verifyRoutes);
  app.route('/api/auth', meRoutes);
  app.route('/api/auth', preferenceRoutes);
  app.route('/api/auth', logoutRoutes);
  app.route('/api/auth', reauthRoutes);
  declareCredentialRoutes(app);
  app.route('/api', patRoutes);
  app.route('/api/mcp-auth', mcpOauthRoutes);
  app.route('/api/auth', oauthRoutes);
  app.route('/api/projects', projectHealthRoutes);
  app.route('/api/projects', projectMetricsRoutes);
  app.route('/api/projects', projectDeviceRoutes);
  app.route('/api/projects', masterCharterRoutes);
}

/** The project document, its designs and the entity routes under a project. */
function mountProjectDocumentRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api', projectConfigSchemaRoutes(ecosystemJsonSchemas, workflowJsonSchemas));
  app.route('/api/workflow-templates', workflowTemplateCatalogueRoutes);
  app.route('/api/projects', projectConfigRoutes);
  app.route('/api/projects', projectSecretRoutes);
  app.route('/api/projects', variableRoutes);
  app.route('/api/projects', reviewRunRoutes);
  app.route('/api/projects', environmentStateRoutes);
  app.route('/api/projects', workflowRoutes);
  app.route('/api/projects', requirementRoutes);
  app.route('/api/projects', suggestionRoutes);
  app.route('/api/projects', stewardRoutes);
  app.route('/api/projects', intakeRoutes);
  app.route('/api/projects', projectPreviewRoutes);
  app.route('/api/projects', projectRoomRoutes);
  app.route('/api/projects', feedbackServerKeyRoutes);
  app.route('/api/projects', feedbackRoutes);
  mountSupportDoors(app);
  app.route('/api/projects', standingRoutes);
  app.route('/api/projects', stewardNoteRoutes);
  app.route('/api/projects', referenceSourceRoutes);
  app.route('/api/projects', feedbackChecklistRoutes);
  app.route('/api/projects', mockupRoutes);
  app.route('/api/projects', lessonRoutes);
  app.route('/api/projects', baDoorRoutes);
  app.route('/api/projects', onboardingRoutes);
  app.route('/api/projects', questionnaireRoutes);
  app.route('/api/projects', contentLanguageRoutes);
  app.route('/api/projects', entityCommentRoutes);
  app.route('/api/projects', automationRoutes);
  app.route('/api/projects', projectMonitoringRoutes);
  app.route('/api/projects', projectServerRoutes);
  app.route('/api/projects', projectSecurityRoutes);
}

/** Ecosystems, their channels, contracts and memberships. */
function mountEcosystemRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/projects', ecosystemProjectRoutes);
  app.route('/api/projects', channelProjectRoutes);
  app.route('/api/projects', contractRoutes);
  app.route('/api/projects', linkProjectRoutes);
  app.route('/api/projects', contractStandingRoutes);
  app.route('/api/issues', contractWaitRoutes);
  app.route('/api/issues', issuePatternRoutes);
  app.route('/api/issues', issueDesignRoutes);
  app.route('/api/ecosystems', ecosystemRoutes);
  app.route('/api/ecosystems', busRoutes);
  app.route('/api/memberships', membershipRoutes);
}

/** Projects, orgs, integrations, members and skills. */
function mountProjectAndOrgRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/projects', projectRoutes);
  app.route('/api/projects', projectRunnerRoutes);
  app.route('/api/orgs', orgRoutes);
  app.route('/api/orgs', orgSecretRoutes);
  app.route('/api/orgs', orgActivityRoutes);
  app.route('/api/orgs', deviceOrgRoutes);
  app.route('/api/orgs', orgKnowledgeRoutes);
  app.route('/api/org-invitations', orgInvitationRoutes);
  app.route('/api/projects', integrationsRoutes);
  app.route('/api/projects', githubConnectRoutes);
  app.route('/api', githubCallbackRoutes);
  // before the connections router, whose `/:id` routes would read `github` as an id
  app.route('/api/integration-connections', githubAppRoutes);
  app.route('/api/integration-connections', integrationConnectionsRoutes);
  app.route('/api/projects', memberRoutes);
  app.route('/api/projects', skillStudioRoutes);
  app.route('/api/invitations', invitationRoutes);
}

/** The work views under a project: issues, standing, labels and jobs. */
function mountProjectWorkRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/projects', issueProjectRoutes);
  app.route('/api/projects', searchRoutes);
  app.route('/api/projects', issueStandingRoutes);
  app.route('/api/projects', developmentOverviewRoutes);
  app.route('/api/projects', forecastRoutes);
  app.route('/api/projects', needsYouRoutes);
  app.route('/api/projects', projectStatusRoutes);
  app.route('/api/projects', statusReportRoutes);
  app.route('/api/projects', projectShareRoutes);
  app.route('/api', reportQueryRoutes);
  app.route('/api', reportRoutes);
  app.route('/api/projects', masterStandingRoutes);
  app.route('/api/projects', runStandingRoutes);
  app.route('/api/projects', labelProjectRoutes);
  app.route('/api/projects', projectActivityRoutes);
  app.route('/api/projects', jobProjectRoutes);
}

/** Issues, comments, attachments, labels, jobs, inbound webhooks and memory. */
function mountIssueAndJobRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/issues', issueAttachmentRoutes);
  app.route('/api/issues', issueExtrasRoutes);
  app.route('/api/issues', issueMergeRoutes);
  app.route('/api/issues', issueCheckRunRoutes);
  app.route('/api/issues', issueMergePullRequestRoutes);
  app.route('/api/uploads', uploadRoutes);
  app.route('/api/issues', issueRoutes);
  app.route('/api/issues', transitionRoutes);
  app.route('/api/issues', issueActivityRoutes);
  app.route('/api/issues', issueDependencyRoutes);
  app.route('/api/issues', issueCriteriaRoutes);
  app.route('/api/issues', issueRequirementRoutes);
  app.route('/api/issues', issueRequirementDesignRoutes);
  app.route('/api/issues', issueLaneRoutes);
  app.route('/api/issues', cleanupIssueRoutes);
  app.route('/api/issues', issuePreviewRoutes);
  app.route('/api/previews', previewRoutes);
  app.route('/api/projects', projectBoxRoutes);
  app.route('/api/boxes', boxRoutes);
  app.route('/api', caseRoutes);
  app.route('/api/recordings', recordingRoutes);
  app.route('/api/rooms', roomRoutes);
  app.on('POST', '/api/body/preview', BODY_PREVIEW_NEEDS_NO_PERMISSION);
  app.route('/api/body', bodyRoutes);
  app.route('/api/comments', commentRoutes);
  app.route('/api/attachments', attachmentRoutes);
  app.route('/api/labels', labelRoutes);
  app.route('/api/jobs', jobRoutes);
  app.route('/api/jobs', jobEventsRoutes);
  app.route('/api/jobs', jobEventsListRoutes);
  app.route('/api/jobs', jobLifecycleDeviceRoutes);
  app.route('/api/jobs', jobLifecycleUserRoutes);
  app.route('/api/jobs', jobTestingSecretsRoutes);
  app.route('/api/jobs', jobVariableRoutes);
  app.route('/api/webhooks', webhookInboundRoutes);
  app.route('/api/mcp-relay', mcpRelayRoutes);
  app.route('/api/git', gitRelayRoutes);
  app.route('/api/memory', memorySearchRoutes);
  app.route('/api/memory', memoryListRoutes);
  app.route('/api/memory', memoryWriteRoutes);
}

/** Prompts, skills, notifications, questions, agents, conversations, sessions and pipeline runs. */
function mountAgentRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/issue-step-contexts', stepHandoffRoutes);
  app.route('/api/notifications', notificationRoutes);
  app.route('/api/projects', notificationVolumeRoutes);
  app.route('/api/me', meAttentionRoutes);
  app.route('/api/me', mePulseRoutes);
  app.route('/api/me', meHomeRoutes);
  app.route('/api/me', productStateRoutes);
  app.route('/api/me', whatsNewRoutes);
  app.route('/api/client', clientSeatRoutes);
  app.route('/api/projects', clientSeatGrantRoutes);
  app.route('/api/questions', questionRoutes);
  app.route('/api', speakerLinkProjectRoutes);
  app.route('/api/conversations', conversationRoutes);
  app.route('/api/agent-sessions', agentSessionAttachmentRoutes);
  app.route('/api/agent-sessions', agentSessionRoutes);
  app.route('/api/pipeline-runs', phaseRoutes);
  app.route('/api/pipeline-runs', pipelineRunReadRoutes);
  app.route('/api/pipeline-runs', pipelineRunRoutes);
  app.route('/api/projects', pipelineRunProjectRoutes);
}

/** The admin console and the runner devices. */
function mountAdminAndDeviceRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/admin', adminRoutes);
  app.route('/api/admin', adminAggregateRoutes);
  app.route('/api/admin', adminAlertRoutes);
  app.use('/api/admin/outbox/*', OUTBOX_IS_INSTANCE_ADMIN);
  app.route('/api/admin', outboxAdminRoutes);
  app.route('/api/admin', instanceSettingsRoutes);
  app.route('/api/admin', forgeFeedbackAdminRoutes);
  app.route('/api/devices', deviceLoginRoutes);
  app.route('/api/devices', deviceGitCredentialRoutes);
  app.route('/api/devices', deviceAuthRoutes);
  app.route('/api/devices', deviceSkillRoutes);
  app.route('/api/devices', deviceMcpServerRoutes);
  app.route('/api/devices', devicePoolRoutes);
  app.route('/api/devices', deviceMasterRoutes);
  app.route('/api', deviceOwnerRoutes);
}
/** Pipeline analytics, release batches, schedules, knowledge and the remaining resources. */
function mountRemainingRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/pipeline', pipelineAnalyticsRoutes);
  app.route('/api/projects', releaseBatchRoutes);
  app.route('/api/projects', cleanupProjectRoutes);
  app.route('/api/projects', releasePageRoutes);
  app.route('/api/schedules', scheduleRoutes);
  app.route('/api/forge/feedback', forgeFeedbackRoutes);
  // retired by REQ-47 BC-8: each route answers where reports about Forge go now
  app.route('/api/agent-reports', agentReportsRetiredRoutes);
  app.route('/api/shares', shareOpenRoutes);
  app.route('/api/projects', knowledgeRoutes);
  app.route('/api', teachingRoutes);
  app.route('/api/projects', findRoutes);
  app.route('/api/projects', runContextRoutes);
  app.route('/api/projects', agreementRoutes);
  app.route('/api/skills', skillCrudRoutes);
  app.route('/api/runners', runnerRoutes);
  app.route('/api/projects', projectSnapshotRoutes);
  app.route('/api/projects', issueGraphRoutes);
  app.route('/api/projects', runnerLoadRoutes);
  app.route('/api/projects', agentSessionProjectReadRoutes);
}
