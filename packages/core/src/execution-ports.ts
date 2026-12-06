// The execution context's ports, filled once at boot by the process entry. Each execution kernel
// imports only kernel and platform modules and each execution domain only its own context or one
// before it (ADR 0008), so what they need from above is handed in here, from the owners' faces.

import { provideAgentSessionsPorts } from './agent-sessions/index.js';
import { boxDemand, boxHealthBeat, provideBoxesPorts } from './boxes/index.js';
import { cleanupFirePlan } from './cleanup/index.js';
import { latestIssueCommentWith, postIssueNotice, postIssueNoticeOnce } from './comments/index.js';
import { registerConversationAgentBridge, resolveProjectHandle } from './conversations/index.js';
import { db } from './db/client.js';
import {
  declaredRunElsewhere,
  declaredRunOfCall,
  deviceHolderUserId,
  liveMasterSessionOf,
  openReviewRun,
  provideDevicesPorts,
  readRunnerPoolRead,
  residentMasterSql,
} from './devices/index.js';
import {
  contractProviderGate,
  loadContractContext,
  openRunsOf,
  pathsNamedIn,
  recordContractContext,
  renderContractContext,
  unansweredDocuments,
} from './ecosystem/index.js';
import { casesOwedPorts } from './execution-ports-cases.js';
import { fileSignalFeedback, owedAgentConfirms, owedTriages } from './feedback/index.js';
import { channelRunnerHead, cmpVersion } from './integrations/github/index.js';
import {
  applyGrantedMcpServers,
  decryptSecret,
  getStorage,
  isVaultConfigured,
} from './integrations/index.js';
import { callFastModel } from './integrations/llm/index.js';
import {
  gitRemoteThroughForge,
  isHttpsGitUrl,
  projectsWithHostCredential,
  readPullRequestsForIssues,
} from './integrations/source-host/index.js';
import {
  decisionsNamingProduction,
  draftFeedbackCarriers,
  draftIssuesPeopleFiled,
  filingsMarked,
  owedFilings,
  owedMarks,
  owedReviews,
  recordRunSecretResolve,
  resolveIssueKeyInProject,
  runSecretRefsOfSession,
} from './issues/index.js';
import {
  countInFlightByRunner,
  insertInterventionEvent,
  jobsOfSession,
  provideJobsPorts,
  resolveSessionMcpServers,
  scrubSessionSecrets,
} from './jobs/index.js';
import { formatIssueRef } from './lib/issue-ref.js';
import { liveChecksOf, provideMastersPorts } from './masters/index.js';
import { foreignScriptChars } from './memory/index.js';
import { emitNotification, tellSessionPrompt } from './notifications/index.js';
import { currentOnboardingBrief } from './onboarding/index.js';
import {
  emitPipelineWedge,
  landedWorkOwed,
  resolvePipelineWedge,
  shippedReleasesOf,
  wedgedWorkOwed,
} from './pipeline/index.js';
import { registerRoomBridge } from './previews/index.js';
import {
  actingSecretRefsOfSession,
  dispatchStateOf,
  gateOf,
  judgingEnvironmentOf,
  parseRepository,
  personGateOf,
  policyGapOf,
  policyRefusal,
  policyRefusalOf,
  readContentLanguage,
  readDeclaredSource,
  readEffectivePolicy,
  readGateModes,
  readMasterMode,
  readProjectDocument,
  readVerifiedJudge,
  remoteOf,
  requirePolicy,
  withDeclaredSource,
} from './project-config/index.js';
import {
  buildChatPreamble,
  buildPipelinePreambleStructured,
  servedCheckoutOrientation,
  TOOL_REFERENCE,
} from './prompt/index.js';
import {
  type AskInput,
  answeredOnIssuesSince,
  answerOf,
  askQuestion,
  expirePermissionPrompt,
  issuesAPersonOwes,
  questionsOwedToAgents,
  registerWaiter,
  voidCancelledRunQuestions,
  waiterFor,
} from './questions/index.js';
import {
  agentOwedHolds,
  createReleaseBatch,
  heldFromUnattendedCut,
  latestShippedRelease,
  loadReleaseRoster,
  owedReleaseNotes,
  provideReleaseBatchPorts,
  readEndedRunHolds,
  releaseActsOwed,
  releaseApprovalsOwed,
  releaseMergesOwed,
  shippedReleaseRuns,
  unnamedReleases,
  warnedReleaseNotes,
} from './release-batch/index.js';
import {
  intakeFailedRequirements,
  owedBreakdowns,
  owedRequirementRevisions,
  proposedDraftRequirements,
  recordRequirementSecretRead,
  requirementIdIn,
  requirementJudgedBy,
  requirementSecretRefsOfSession,
} from './requirements/index.js';
import { recordCarried } from './run-context/index.js';
import { recordOrientationCarried } from './run-context-ports.js';
import { provideRunnersPorts } from './runners/index.js';
import {
  provideSchedulesPorts,
  redispatchScheduleSessionOnFailover,
  settleSessionFires,
} from './schedules/index.js';
import { recordSkillActivityEvent, resolveRegisteredEffectiveSkills } from './skills/index.js';
import { masterStandingsOwed, questionsNotHeld } from './standing/index.js';
import { sendStatusReport } from './status-reports/index.js';
import {
  breakdownsHeldBySteward,
  masterHolds,
  openStewardAsks,
  releaseNamerOf,
  stewardJobCredential,
  stewardSlotDemand,
} from './steward/index.js';
import { acceptGateOf } from './suggestions/index.js';
import {
  classifyCommand,
  droppedUnansweredOf,
  projectReadBox,
  replyMetricsLineOf,
  runOpsCall,
  secretEnvOf,
  unhandledMessagesOf,
  withoutSecrets,
} from './support/index.js';
import {
  issueMockupsOf,
  loadArtifactContext,
  loadPinnedContracts,
  loadRequirementContext,
  owedDesignApprovals,
  owedDesignRevisions,
  recordArtifactContext,
  renderArtifactContext,
  renderIssueMockups,
  renderPinnedContracts,
} from './workflows/index.js';
import { boxIsListening, sendToBoxNow, wakeMastersForProject } from './ws/index.js';

/** Forge's git relay URL for a repository whose binding reaches git only through it (REQ-73 BC-5), else null. */
/**
 * Each draft filed for an owed merge and marked at it, with the oldest shipped release cut after the
 * merge landed (ISS-774): read from Forge's rows, never the repository, so it is the release the
 * master names in its shipped-in record, which checks containment itself; null while none shipped.
 */
async function filingRecordsOwed(projectId: string) {
  const marked = await filingsMarked(projectId);
  if (marked.length === 0) return [];
  const shipped = await shippedReleaseRuns(projectId);
  return marked.map((m) => ({
    issueId: m.issueId,
    key: m.key,
    number: m.number,
    commit: m.commit,
    release: shipped.find((r) => r.cutAt >= m.landedAt)?.version ?? null,
  }));
}

async function relayRemoteOf(projectId: string, repository: string): Promise<string | null> {
  const ref = parseRepository(repository);
  return ref.kind === 'hosted'
    ? gitRemoteThroughForge(projectId, { host: ref.host, path: ref.path })
    : null;
}

/** A checkout's remote: Forge's git relay where the project's binding is relayed, else the host's own URL. */
async function checkoutRemoteOf(projectId: string, repository: string): Promise<string> {
  return (await relayRemoteOf(projectId, repository)) ?? remoteOf(repository);
}

/** What the testing-secrets door reads and writes for a declared run, where no job holds it, and the door a person declares a review run at. */
/** The refs a declared run's session read, on the issues it judges and on a requirement it judges. */
const secretRefsReadBy = async (sessionId: string) => [
  ...(await runSecretRefsOfSession(sessionId)),
  ...(await requirementSecretRefsOfSession(sessionId)),
  // and what it read at the acting door, a master's session or a run's (REQ-88)
  ...(await actingSecretRefsOfSession(sessionId)),
];

export const declaredRunSecretPorts = {
  shippedReleaseOf: async (projectId: string, issueId: string) =>
    (await shippedReleasesOf(projectId, [issueId])).get(issueId) ?? null,
  declaredRunOfCall,
  declaredRunElsewhere,
  liveMasterSessionOf,
  decisionsNamingProduction,
  recordRunSecretResolve,
  requirementJudgedBy,
  recordRequirementSecretRead,
  openReviewRun,
  runOpsCall,
};

/** The design and contract context a job's issue reaches, and the record of what its prompt carried. */
const JOB_CONTEXT = {
  loadArtifactContext,
  renderArtifactContext,
  loadRequirementContext,
  issueMockupsOf,
  renderIssueMockups,
  loadPinnedContracts,
  renderPinnedContracts,
  pathsNamedIn,
  loadContractContext,
  renderContractContext,
  recordArtifactContext,
  recordContractContext,
  recordCarried,
};

/**
 * A script schedule's filing (REQ-87 BC-2): filed by the project's own agent and seen on the
 * schedule, so it reads as the schedule's, never a person's; joined by its signal key.
 */
async function fileScriptFeedback({
  projectId,
  schedule,
  request,
}: Parameters<Parameters<typeof provideSchedulesPorts>[0]['fileScriptFeedback']>[0]) {
  const agent = await db.transaction((tx) => resolveProjectHandle(tx, projectId));
  const filed = await fileSignalFeedback({
    projectId,
    actor: { userId: agent.userId, agency: 'agent' },
    request: {
      kind: request.kind,
      title: request.title,
      screen: `schedule ${schedule.name}`,
      ...(request.body !== undefined ? { body: request.body } : {}),
      ...(request.severity ? { severity: request.severity } : {}),
    },
    signalKey: request.signalKey,
    source: { projectId, issueId: null, runId: null, clientVersion: null },
  });
  return filed.ok
    ? { ok: true as const, key: filed.key, created: filed.created }
    : { ok: false as const, why: filed.refusals.map((r) => `${r.code}: ${r.detail}`).join('; ') };
}

/**
 * The live checks the latest shipped release owes (ISS-1200), with what decides whether a judge can
 * get in to take them (FB-611): the environment the project judges on and its testing profile, and
 * which of their issues a person owes an open question on. Nothing more is read where none is owed.
 */
async function liveChecksOwed(projectId: string) {
  const checks = liveChecksOf(await latestShippedRelease(projectId));
  if (checks.length === 0) return { checks, judging: null, questioned: [] };
  const [project, questioned] = await Promise.all([
    readProjectDocument(projectId),
    issuesAPersonOwes(
      db,
      checks.map((c) => c.issueId),
    ),
  ]);
  return { checks, judging: project ? judgingEnvironmentOf(project.document) : null, questioned };
}

/**
 * Member messages a room could not take in the last day (ISS-1046), and the owner's or bot-named
 * messages it dropped with no turn taking them and nobody answering since (ISS-1417).
 */
const unhandledRoomMessagesOwed = async (projectId: string) => {
  const since = new Date(Date.now() - 24 * 60 * 60_000);
  return [
    ...(await unhandledMessagesOf(projectId, since)),
    ...(await droppedUnansweredOf(projectId, since)),
  ];
};

/** The questions a box asks for its master. */
const deviceQuestions = {
  // the box names its issue as `forge-runner question ask --issue ISS-n` does: a display key is
  // resolved in the project it asks in, and one naming no issue there is refused by name (ISS-619)
  askQuestion: async (input: { projectId: string; issueId?: unknown }) =>
    askQuestion({
      ...input,
      ...(typeof input.issueId === 'string'
        ? { issueId: await resolveIssueKeyInProject(input.issueId, input.projectId) }
        : {}),
    } as AskInput),
  registerWaiter,
  waiterFor,
  answerOf,
  expirePermissionPrompt,
  raiseSessionPrompt: tellSessionPrompt,
};

/**
 * The kernels that hand a frame to a box's open socket, never written down: the runners' asks, and
 * a box act carrying a session value (ISS-1386), which rests in no outbox row.
 */
function provideSocketAskers(): void {
  provideBoxesPorts({ sendToBoxNow });
  provideRunnersPorts({
    countInFlightByRunner,
    residentMasterSql,
    readRunnerPoolRead,
    boxIsListening,
    sendToBoxNow,
  });
}

export function provideExecutionPorts(): void {
  provideReleaseBatchPorts({
    contractProviderGate,
    // a release at its gate wakes the master the way an issue arriving there does
    wakeMasters: (projectId) =>
      wakeMastersForProject({ projectId, issueId: null, status: 'awaiting_release' }),
  });
  provideJobsPorts({
    buildPipelinePreamble: buildPipelinePreambleStructured,
    skillActivity: { recordSkillActivityEvent },
    dispatchPolicy: {
      dispatchState: async (projectId, wanted) =>
        dispatchStateOf(projectId, await requirePolicy(projectId), wanted),
    },
    jobContext: JOB_CONTEXT,
    vault: { isVaultConfigured, decryptSecret },
    mcpServers: { applyGrantedMcpServers },
    stewardJobCredential,
    currentBrief: currentOnboardingBrief,
    redispatchScheduleSessionOnFailover,
  });

  provideAgentSessionsPorts({
    buildChatPreamble,
    toolReference: () => TOOL_REFERENCE,
    attachments: () => getStorage(),
    callFastModel,
    foreignScriptChars,
    readContentLanguage,
    resolveRegisteredEffectiveSkills,
    settleSessionFires,
    voidCancelledRunQuestions,
    redispatchScheduleSessionOnFailover,
    deviceHolderUserId,
    insertInterventionEvent,
    resolveSessionMcpServers,
    boxIsListening,
    sendToBoxNow,
    scrubSessionOutput: async (sessionId, data) =>
      scrubSessionSecrets(
        {
          id: sessionId,
          jobIds: await jobsOfSession(sessionId),
          read: await secretRefsReadBy(sessionId),
        },
        data,
      ),
  });

  provideDevicesPorts({
    readEffectivePolicy,
    readGateModes,
    policyRefusal,
    policyRefusalOf,
    policyGapOf: (projectId, held, status) =>
      policyGapOf(projectId, held as Parameters<typeof policyGapOf>[1], status),
    requirePolicy,
    readPullRequestsForIssues,
    readDeclaredSource,
    checkoutRemoteOf,
    relayRemoteOf,
    withDeclaredSource,
    projectsWithHostCredential,
    isHttpsGitUrl,
    channelRunnerHead,
    cmpVersion,
    checkoutOrientation: servedCheckoutOrientation,
    recordOrientationCarried,
    questions: deviceQuestions,
    comments: { postIssueNotice, postIssueNoticeOnce, latestIssueCommentWith },
    projectHandleUserId: async (tx, projectId) =>
      (await resolveProjectHandle(tx, projectId)).userId,
    requirementIdOf: (projectId, ref) => requirementIdIn(db, projectId, ref),
    stewardSlotDemand,
    boxDemand,
    boxHealthBeat,
    wakeMasters: (projectId) =>
      wakeMastersForProject({ projectId, issueId: null, status: 'open' }),
    tellOwner: (notice) =>
      emitPipelineWedge({
        projectId: notice.projectId,
        hop: 'heartbeat',
        entity: 'runner',
        entityId: notice.entityId,
        reason: notice.reason,
        action: notice.nextStep,
        title: notice.title,
        summary: notice.summary,
        nextStep: notice.nextStep,
      }),
    untellOwner: resolvePipelineWedge,
  });

  provideSocketAskers();

  provideSchedulesPorts({
    cleanupFire: cleanupFirePlan,
    emitNotification,
    loadReleaseRoster,
    heldFromUnattendedCut,
    createReleaseBatch,
    sendStatusReport,
    commandReads: classifyCommand,
    secretEnvOf,
    projectReadBox,
    withoutSecrets,
    fileScriptFeedback,
  });

  provideMastersPorts({
    channelOwed: async (projectId) => ({
      documents: await unansweredDocuments(projectId),
      builderRuns: await openRunsOf(projectId),
    }),
    breakdownsOwed: owedBreakdowns,
    revisionsOwed: owedRequirementRevisions,
    triagesOwed: (projectId) => owedTriages(projectId),
    // the accept door's own check, then the triage door's, each on the master's own account (ISS-1273)
    proposedTriageAct: async (projectId) => {
      const accept = await acceptGateOf(projectId, 'feedback_triage');
      if (await masterHolds(projectId, accept.permission)) return 'accept';
      const route = await personGateOf(projectId, 'triage');
      return (await masterHolds(projectId, route.permission)) ? 'route' : null;
    },
    confirmsOwed: owedAgentConfirms,
    designsOwed: owedDesignRevisions,
    designApprovalsOwed: owedDesignApprovals,
    releaseNotesOwed: owedReleaseNotes,
    releaseNotesWarned: warnedReleaseNotes,
    releasesUnnamed: unnamedReleases,
    releaseNamer: releaseNamerOf,
    releaseMergesOwed,
    releaseApprovalsOwed,
    releaseActsOwed,
    masterStandingsOwed,
    answersSince: async (projectId, after) =>
      (await answeredOnIssuesSince(projectId, after)).map((a) => ({
        issueKey: formatIssueRef(a.issuePrefix, a.issSeq),
        questionId: a.questionId,
        outcome: a.resume,
      })),
    contentLanguageOf: async (projectId) => (await readContentLanguage(projectId)).contentLanguage,
    stewardAsks: openStewardAsks,
    // a question whose issue holds a decision of the master's is off its line while it holds (ISS-1401)
    questionsOwed: async (projectId) => questionsNotHeld(await questionsOwedToAgents(projectId)),
    breakdownsHeldBySteward,
    landedWorkOwed,
    wedgedWorkOwed,
    mergesOwed: async (projectId) => ({
      marks: (await owedMarks(projectId)).map((m) => ({
        issueId: m.issueId,
        key: m.key,
        number: m.number,
        commit: m.commit,
      })),
      filings: (await owedFilings(projectId)).map((f) => ({
        number: f.number,
        commit: f.commit,
        title: f.title,
        url: f.url,
      })),
      recordings: await filingRecordsOwed(projectId),
    }),
    masterGate: (projectId) => gateOf(projectId, 'master_admitted_only'),
    masterMode: readMasterMode,
    draftCarriersWaiting: draftFeedbackCarriers,
    intakeFailuresOwed: intakeFailedRequirements,
    unhandledRoomMessagesOwed,
    ...casesOwedPorts,
    replyMetricsLine: replyMetricsLineOf,
    reviewsOwed: async (projectId) => owedReviews(projectId, await readVerifiedJudge(projectId)),
    liveChecksOwed,
    releaseHoldsOwed: agentOwedHolds,
    endedRunHolds: (projectId) => readEndedRunHolds(projectId),
    requestsWaiting: async (projectId) => [
      ...(await draftIssuesPeopleFiled(projectId)).map((r) => ({
        kind: 'issue' as const,
        key: r.key,
      })),
      ...(await proposedDraftRequirements(projectId)).map((r) => ({
        kind: 'requirement' as const,
        key: r.key,
      })),
    ],
  });

  registerConversationAgentBridge();
  registerRoomBridge();
}
