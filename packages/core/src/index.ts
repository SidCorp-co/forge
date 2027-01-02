// The composition root: run the start sequence, mount the route registry, serve, wind down.

import './error-tracking-init.js';
import { createServer, type Server as HttpServer } from 'node:http';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import pkg from '../package.json' with { type: 'json' };
import { provideAgreementsPorts } from './agreements/index.js';
import {
  admitChatRestWrite,
  agreedRecordsIn,
  holdChatRestWrite,
  provideAgreementReplay,
  provideChatTools,
  provideHeldWriteVets,
  provideNeedsYouDecisionRead,
  provideTranscriptFindPort,
  refuseChatToolWrite,
  registerRoomBridges,
  registerRoomChat,
  registerWebConversationAdapter,
} from './assistant/index.js';
import { demoMemberId } from './auth/index.js';
import { runOnceBackfills, startDeferredBackfills } from './boot-backfills.js';
import { provideCapabilityHoldings } from './capability-ports.js';
import { askingCaseOf } from './cases/index.js';
import { CHAT_PROVIDED_TOOLS } from './chat-tools.js';
import { insertComment } from './comments/index.js';
import { askingMessageOf } from './conversations/index.js';
import { provideCredentialPorts } from './credential-ports.js';
import { logUnprovenPatPeppers } from './credentials/pat.js';
import { recordTokenPluginVersion } from './credentials/pat-plugin-version.js';
import { closeDb, db } from './db/client.js';
import { runEmbeddingDimCheck } from './db/embedding-dim-check.js';
import { openReembedWindowAtBoot } from './db/reembed-job.js';
import { needsYouViewerOf, readNeedsYouDecisions } from './development/index.js';
import { connectorReportsOf, recordDevicePluginVersion } from './devices/index.js';
import { provideMasterFailureWiring } from './devices-master-ports.js';
import {
  contractHolding,
  contractVersionReads,
  fenceChannelWay,
  interfaceContractsOf,
} from './ecosystem/index.js';
import { declaredRunSecretPorts, provideExecutionPorts } from './execution-ports.js';
import { provideFastLanePorts } from './fast-lane/index.js';
import { provideFeedbackDependents, requirementFeedbackAs } from './feedback/index.js';
import { scheduleRecallCheck, transcriptThroughFind } from './find/index.js';
import { releaseClaimsFor, releaseLegFor } from './forecast/index.js';
import { valueCheckHeld } from './intake/index.js';
import { registerAllIntegrations } from './integration-registry.js';
import { refreshChannelRunnerHead, servesRunnerReleases } from './integrations/github/index.js';
import {
  assertVaultBootSafety,
  provideForgeReads,
  provideWorkEvidence,
} from './integrations/index.js';
import { bootstrapChatProviders } from './integrations/llm/index.js';
import { startRocketChatManager, stopRocketChatManager } from './integrations/rocketchat/index.js';
import {
  activeIssuePrefix,
  advanceStepsOnChangeRequest,
  changeRequestLinkReadings,
  citedIssues,
  claimIssuePrefix,
  explainNoIssue,
  heldIssuePrefixes,
  issueExists,
  issueIdOfKey,
  issueKeysAndTitles,
  issueTaskOf,
  refuseUnresolvedIssueKey,
  resolveIssuesForChangeRequest,
  titleRangeRefusals,
} from './issues/index.js';
import { recordSecretResolve, rememberHandedOut, resolvePipelineContext } from './jobs/index.js';
import { provideKnowledgeDomainPorts } from './knowledge-ports.js';
import { provideLessonDomainPorts } from './lessons-ports.js';
import { loadProjectAccess, provideProjectOrg, provideVisibleProjects } from './lib/authz.js';
import { provideContractVersionReads } from './lib/contract-versions.js';
import { provideDataPolicy } from './lib/data-egress.js';
import { provideDoorCatalog } from './lib/door-catalog.js';
import { coreDrain } from './lib/drain.js';
import { env } from './lib/env.js';
import { provideEphemeralPublisher } from './lib/ephemeral.js';
import { reportStarted } from './lib/error-tracking.js';
import { installFatalExit } from './lib/fatal-exit.js';
import { logger } from './lib/logger.js';
import { sourceCommit } from './lib/source-commit.js';
import { provideWrittenLangPorts } from './lib/written-lang.js';
import { CHAT_RECORD_VETS, servedDoorCatalog } from './mcp/index.js';
import { registerMemoryReconcileWorker } from './memory/index.js';
import { provideMemoryDomainPorts } from './memory-ports.js';
import { provideMessageReads } from './messaging/reads.js';
import { doorCalls } from './metrics/index.js';
import { provideChatWriteHold } from './middleware/chat-write-hold.js';
import { allowedOrigins, corsMiddleware } from './middleware/cors.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { requestLogger } from './middleware/logger.js';
import { provideFenceWay } from './middleware/pat-fence.js';
import { providePluginVersionRecorders } from './middleware/plugin-version.js';
import { closeRateLimitStore } from './middleware/rate-limit.js';
import { readMemo } from './middleware/read-memo.js';
import { type RequestIdVars, requestId } from './middleware/request-id.js';
import {
  provideRouteRefSources,
  refuseUnresolvedRefs,
  resolvingRouteRefs,
  unaddressableProjectSlug,
} from './middleware/route-refs.js';
import { serverTiming } from './middleware/server-timing.js';
import { mockupsForFeedback } from './mockups/index.js';
import { emitNotification, invitationNoticeKey } from './notifications/index.js';
import { declareOutboxQueues, startOutboxWorker, stopOutboxWorker } from './outbox/index.js';
import { registerOutboxConsumers } from './outbox-consumers.js';
import { providePermissionPorts } from './permission-ports.js';
import { adminsToAsk, readsTechnical } from './permissions/index.js';
import { pipelineRunProjectId } from './pipeline/index.js';
import { providePreferencesPorts } from './preferences/index.js';
import {
  approvedPreviewOf,
  provideKeptPreviewWriter,
  provideRoomSettleWriter,
  withPreviewHosts,
} from './previews/index.js';
import {
  encryptPlaintextBindingSecrets,
  provideProjectConfigPorts,
  readContentLanguage,
  readDeclaredSource,
  readProjectDocument,
} from './project-config/index.js';
import { readProjectStatus, statusViewerOf } from './project-status/index.js';
import {
  findProjectIdBySlug,
  findProjectOrgId,
  findProjectSlugs,
  findVisibleProjectIds,
  listProjectHeads,
  projectDocumentNames,
  projectHead,
  provideProjectsPorts,
} from './projects/index.js';
import { startBoss, stopBoss } from './queue/boss.js';
import {
  landingReads,
  liveBuildHolds,
  registerDeployWorker,
  registerReleaseBatchFinish,
  releasedLineReads,
  releaseRunsCarrying,
} from './release-batch/index.js';
import { releaseShareSource } from './release-page/index.js';
import { provideReportPorts } from './report-ports.js';
import { registerReportQueries } from './report-queries/index.js';
import {
  checkTemplateNarrative,
  keptExecutionFrames,
  keptRunFrames,
  messageShareSource,
  runTemplate,
  templateShareSource,
} from './reports/index.js';
import {
  provideInterfaceContracts,
  provideRequirementDependents,
  roomSettleWriter,
} from './requirements/index.js';
import { mountRoutes } from './route-registry.js';
import { provideRunContextDomainPorts } from './run-context-ports.js';
import { bootstrapRunnerAdapters, deviceProjectIds } from './runners/index.js';
import { provideSandboxPorts } from './sandbox/index.js';
import { startTimers, stopTimers } from './schedules/index.js';
import { provideShareSubjectSources } from './shares/index.js';
import { runShutdown, type ShutdownSteps } from './shutdown.js';
import { seedBuiltinSkills, sweepPolicyLanded } from './skills/index.js';
import { provideStandingPorts } from './standing-ports.js';
import { provideStatusReportsPorts, statusReportShareSource } from './status-reports/index.js';
import { provideStewardDomainPorts } from './steward-ports.js';
import {
  proposeRequirementDuplicate,
  redactFeedbackSuggestions,
  staleOnTargetRevised,
  writeKeptPreview,
} from './suggestions/index.js';
import { readSecretSlots, registerSupportRooms } from './support/index.js';
import { provideSupportPorts } from './support-ports.js';
import { provideTierPorts, TIER_READS } from './tier-ports.js';
import { coreTimers } from './timer-registry.js';
import { servedWebBuild } from './web-host/index.js';
import { readServing } from './whats-new/index.js';
import { registerWidgetConversationAdapter, widgetCors } from './widget/index.js';
import { provideWorkPorts } from './work-ports.js';
import { workflowDesign } from './workflows/index.js';
import { attachWs, closeWs, publishEphemeralFrame } from './ws/index.js';

provideProjectOrg(findProjectOrgId);
providePluginVersionRecorders({
  device: recordDevicePluginVersion,
  token: recordTokenPluginVersion,
});
provideRouteRefSources({
  projectIdOfSlug: findProjectIdBySlug,
  projectSlugsOf: findProjectSlugs,
  issueIdOfKey,
  issueExists,
  refuseIssueKey: refuseUnresolvedIssueKey,
});
// a fence refusal names the channel act toward a project its credential does not reach (ISS-1279)
provideFenceWay(fenceChannelWay);
provideVisibleProjects(findVisibleProjectIds);
provideEphemeralPublisher(publishEphemeralFrame);
provideCredentialPorts();
providePermissionPorts();
provideWorkPorts();
provideExecutionPorts();
provideCapabilityHoldings();
// the fast lane reads an issue's approved preview from the previews module (REQ-39 BC-7)
provideFastLanePorts({ approvedPreviewOf });
provideStatusReportsPorts({
  readProjectStatus: ({ projectId, access, userId, agency, days, now }) =>
    readProjectStatus(projectId, statusViewerOf(access, userId, agency), days, now),
  runTemplate: async (args) => {
    const { document, narrative, notDrawn } = await runTemplate({ ...args, surface: 'rest' });
    return { document, narrative, notDrawn };
  },
  checkTemplateNarrative,
});
// a message's blocks, a template's output and a kept template report: each is frozen by the module
// that owns it into one report document (REQ-32 A4, A7, B3); a release page is frozen as its user
// view (REQ-40 BC-11)
provideShareSubjectSources([
  messageShareSource,
  templateShareSource,
  statusReportShareSource,
  releaseShareSource,
]);
// the seen-mark rule asks which release this instance serves, which What's new reads (REQ-40 BC-10)
providePreferencesPorts({
  serving: async () => {
    const { environment, release } = await readServing();
    return { environment, version: release?.version ?? null };
  },
});
provideRunContextDomainPorts();
provideAgreementsPorts({ issueTaskOf });
provideKnowledgeDomainPorts();
provideMemoryDomainPorts();
provideProjectsPorts({
  claimIssuePrefix,
  notifyInvitee: async ({ invitationRef, ...notice }) => {
    await emitNotification({
      ...notice,
      type: 'invitation_received',
      resolutionKey: invitationNoticeKey(invitationRef),
    });
  },
  unaddressableSlug: unaddressableProjectSlug,
});
provideWrittenLangPorts({
  contentLanguageOf: async (projectId) => (await readContentLanguage(projectId)).contentLanguage,
});
provideTierPorts();
provideProjectConfigPorts({
  secretSlots: readSecretSlots,
  ...TIER_READS,
  projectDocumentNames,
  unaddressableSlug: unaddressableProjectSlug,
  jobOfCredential: resolvePipelineContext,
  connectorReportsOf,
  recordSecretResolve,
  rememberHandedOut,
  noteOnIssue: async (tx, { issueId, authorId, body }) => {
    await insertComment(
      {
        issueId,
        authorId,
        authorDeviceId: null,
        parentId: null,
        intent: 'note',
        writtenLang: 'en',
        body,
      },
      tx,
    );
  },
  ...declaredRunSecretPorts,
  askOf: (projectId, ask) =>
    ask.kind === 'case' ? askingCaseOf(projectId, ask.id) : askingMessageOf(projectId, ask.id),
});
// the chat toolset composed below describes the registered queries, so they are registered first
registerReportQueries();
provideReportPorts();
provideSupportPorts();
provideMasterFailureWiring();
provideStandingPorts();
provideChatTools(CHAT_PROVIDED_TOOLS);
provideTranscriptFindPort({ transcriptThroughFind });
provideHeldWriteVets(CHAT_RECORD_VETS);
provideDoorCatalog({
  doorCatalog: servedDoorCatalog,
  doorCalls: (projectId, days) => doorCalls(projectId, servedDoorCatalog(), days),
});
// the decisions the chat makes on the person's word (REQ-41 BC-25) are the ones their Needs you reads
provideNeedsYouDecisionRead(async (projectId, userId) => {
  const access = await loadProjectAccess(projectId, userId);
  return (await readNeedsYouDecisions(projectId, needsYouViewerOf(access, userId, 'human'), access))
    .decisions;
});
provideDataPolicy(
  async (projectId) => (await readProjectDocument(projectId))?.document.sensitiveData,
);
provideMessageReads({
  activeIssuePrefix,
  heldIssuePrefixes,
  citedIssues,
  workflowDesign,
  contractHolding,
  readsTechnical,
  // an execution's frames ground a figure as a run's do; the ids a turn names are read in both
  reportRunFrames: async (projectId, ids, tx) => [
    ...(await keptRunFrames(projectId, ids, tx)),
    ...(await keptExecutionFrames(projectId, ids, tx)),
  ],
  agreedRecords: agreedRecordsIn,
});
provideForgeReads({
  declaredRepository: async (projectId) => (await readDeclaredSource(projectId)).repository,
  adminHolders: adminsToAsk,
  issuesForChangeRequest: (args) => resolveIssuesForChangeRequest(args),
  noIssueForChangeRequest: (args) => explainNoIssue(args),
  changeRequestLinkReadings: (args) => changeRequestLinkReadings(args),
  unreadTitleRanges: (title) => titleRangeRefusals(title ?? ''),
  issueKeys: async (projectId, ids) =>
    new Map([...(await issueKeysAndTitles(projectId, ids))].map(([id, v]) => [id, v.key])),
  projectSlug: async (projectId) => (await projectHead(projectId))?.slug ?? null,
  projectsByIds: listProjectHeads,
  runProjectOf: pipelineRunProjectId,
  deviceProjects: deviceProjectIds,
});
// a change request opened for an issue moves its step to build, each issue in its own write (ISS-951)
provideWorkEvidence({ changeRequestOpen: advanceStepsOnChangeRequest });
provideInterfaceContracts(interfaceContractsOf);
provideContractVersionReads(contractVersionReads);
provideRequirementDependents({
  feedbackOf: requirementFeedbackAs,
  valueCheckHeld,
  revised: staleOnTargetRevised,
  proposeDuplicate: proposeRequirementDuplicate,
  releaseLeg: releaseLegFor,
  releaseClaims: releaseClaimsFor,
  liveBuildHolds,
  ...landingReads,
  ...releasedLineReads,
});
provideKeptPreviewWriter({ write: writeKeptPreview });
provideRoomSettleWriter(roomSettleWriter);
provideFeedbackDependents({
  redactSuggestions: redactFeedbackSuggestions,
  ...mockupsForFeedback,
  releaseRunsCarrying,
});

export const app = new Hono<{ Variables: RequestIdVars }>();

// a chat write to a record route waits for the person to agree, and the agreed write is replayed
// through this app as them (REQ-30 BC-4)
provideChatWriteHold({
  hold: holdChatRestWrite,
  admit: admitChatRestWrite,
  tool: refuseChatToolWrite,
});
provideAgreementReplay((request) => Promise.resolve(app.fetch(request)));
// a script's ctx.forge.get is answered by this app in-process, under its owner's read token (REQ-37)
provideSandboxPorts({ restFetch: (request) => Promise.resolve(app.fetch(request)) });
// a steward act calls each door through this app as the project's steward account (REQ-48 BC-12)
provideStewardDomainPorts((request) => Promise.resolve(app.fetch(request)));
provideLessonDomainPorts();

app.use(
  '*',
  serverTiming((origin) => allowedOrigins().includes(origin)),
);
app.use('*', readMemo());
app.use('*', requestId());
app.use('*', requestLogger());
// the widget's site-key routes answer a binding's own origins, ahead of the global list
app.use('/api/widget/*', widgetCors());
app.use('/api/*', corsMiddleware);
app.use('/mcp', corsMiddleware);
app.use('/api/*', refuseUnresolvedRefs());

app.notFound(notFoundHandler);
app.onError(errorHandler);

mountRoutes(app);
app.fetch = resolvingRouteRefs(app as unknown as Hono<never>, app.fetch);

/**
 * What core tears down on SIGTERM, in order. Every client holding a Postgres connection is ended
 * here, so a draining container gives back its whole connection budget to the server the new one
 * shares (ISS-1020): the chat manager its session connection, the queue pg-boss's pool, and the
 * database step the query pool and the rate limiter's store.
 */
export const coreShutdownSteps: ShutdownSteps = {
  services: [
    { name: 'ws', run: closeWs },
    { name: 'chat-manager', run: stopRocketChatManager },
    { name: 'timers', run: stopTimers },
    { name: 'outbox', run: stopOutboxWorker },
    { name: 'queue', run: stopBoss },
  ],
  database: {
    name: 'db',
    run: async () => {
      await Promise.all([closeRateLimitStore(), closeDb()]);
    },
  },
};

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  // first, so a throw nothing catches during boot or after it is one fatal line and an exit
  installFatalExit();
  const port = env.PORT;
  // a core told to serve a web build (WEB_DIST_DIR) it cannot read stops here, naming the fix
  servedWebBuild();

  // the stored vector columns' own width, read where it lives: the re-embed job of this core
  // (`db/reembed-job.ts`) changes it, so a compile-time constant would refuse the result. With a
  // re-embed configured a column behind `EMBEDDINGS_DIM` opens the window and the boot goes on;
  // the model is never called here.
  await openReembedWindowAtBoot(env.EMBEDDINGS_DIM, process.env);
  await runEmbeddingDimCheck(env.EMBEDDINGS_DIM);
  scheduleRecallCheck(env.EMBEDDINGS_RECALL_CORPUS);

  await startBoss();
  await declareOutboxQueues();
  await assertVaultBootSafety();
  const encryptedBindingSecrets = await encryptPlaintextBindingSecrets();
  if (encryptedBindingSecrets > 0) {
    logger.info({ encryptedBindingSecrets }, 'vault: plaintext inbound webhook secrets encrypted');
  }
  await logUnprovenPatPeppers();
  registerAllIntegrations();
  await registerDeployWorker();
  await seedBuiltinSkills(db);
  await runOnceBackfills();
  await sweepPolicyLanded();
  bootstrapChatProviders();
  registerWebConversationAdapter();
  registerWidgetConversationAdapter();
  registerRoomChat();
  registerRoomBridges();
  registerSupportRooms();
  bootstrapRunnerAdapters();
  await registerMemoryReconcileWorker();
  await registerReleaseBatchFinish();
  registerOutboxConsumers();
  await startOutboxWorker();

  // a preview host (`<label>.<PREVIEW_DOMAIN>`) is answered by the preview relay before the API
  // routes, as raw Node requests it streams to the box (REQ-39); both sit behind the drain, which
  // counts each request and answers a new one 503 once shutdown begins (ISS-930)
  const server = serve(
    {
      fetch: app.fetch,
      port,
      // a demo core signs a member in with no credential (auth/demo.ts), so it answers on loopback only
      ...(env.FORGE_DEMO_MODE ? { hostname: '127.0.0.1' } : {}),
      createServer: ((options, listener) =>
        createServer(options, coreDrain.gate(withPreviewHosts(listener)))) as typeof createServer,
    },
    (info) => {
      logger.info({ port: info.port }, '@forge/core listening');
      reportStarted(pkg.version, sourceCommit);
    },
  );

  attachWs(server as unknown as HttpServer, { credentialless: demoMemberId });
  startDeferredBackfills();

  void startRocketChatManager().catch((err) =>
    logger.error({ err }, 'rocketchat: manager start failed'),
  );

  await startTimers(coreTimers());
  if (servesRunnerReleases()) void refreshChannelRunnerHead();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const code = await runShutdown(signal, server, coreShutdownSteps);
    process.exit(code);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}
