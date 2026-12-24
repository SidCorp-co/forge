// The composition root's half of every port the work context declares: the modules work may not
// import, handed to it at boot so work stays upstream of execution and of the contexts below it.

import { countsAsReport } from '@forge/contracts/feedback';
import { RUN_STANDING_LIST_MAX } from '@forge/contracts/run-standing';
import { fireOfCaller, issueDeleteRefusal } from './agent-reports/index.js';
import {
  agentSessionEventsRetention,
  chatDoorOfToken,
  deriveSessionFinal,
  EMPTY_USAGE_TOTALS,
  recordModelCallUsage,
  resolveSessionSend,
  stampFinalizeAttempt,
  transitionSessions,
  usageSessionMatch,
  usageTotalsByRun,
  usageTotalsForRun,
  usageTotalsSelection,
} from './agent-sessions/index.js';
import { publishToConversationReaders, WEB_CONVERSATION_EVENT } from './assistant/index.js';
import { provideAutomationPorts } from './automation/index.js';
import { betaKeysOf, provideBetaPortPorts } from './beta-port/index.js';
import { cleanupOwesLandingCheck, recordMergeCheckCleanup } from './cleanup/index.js';
import { postIssueNotice, postIssueNoticeOnce, provideCommentPorts } from './comments/index.js';
import {
  appendMessagesIn,
  CONVERSATION_AGENT_MARKER,
  existingProjectHandle,
  handleForProject,
  openOrExtendWindow,
  persistConversationAttachment,
  readConversationAgentMeta,
  resolveProjectHandle,
} from './conversations/index.js';
import { provideDevelopmentPorts } from './development/index.js';
import { ADMITTED_RUNNER, readRunGate } from './devices/index.js';
import {
  decideChannelGate,
  doorOf,
  landingDriftRefusal,
  landingLagRefusal,
  landingWorld,
  readAdoptionRecord,
  settlingContractVersion,
  tokenIdOf,
} from './ecosystem/index.js';
import { fastLaneMergeRefusal } from './fast-lane/index.js';
import { readProjectForecast } from './forecast/index.js';
import {
  attachToFiled,
  createFeedback,
  feedbackAttachmentOf,
  feedbackIdOfSeq,
  feedbackIdsRoutingTo,
  rowIn as feedbackRowIn,
  joinRoundToSpecFeedback,
  linkIssueToFeedback,
  listFeedbackAs,
  sendMessage as sendFeedbackMessage,
  triageOutcomesOf,
} from './feedback/index.js';
import { issueIdsThroughFind } from './find/index.js';
import { guideRef } from './guides/index.js';
import { getStorage, isEnoent, readStorefrontDrafts } from './integrations/index.js';
import {
  readMergedHead,
  resolveSourceHost,
  SourceHostUnavailable,
} from './integrations/source-host/index.js';
import {
  provideBetaProvenancePort,
  provideCleanupLandingPort,
  provideCommitPlacement,
  provideFailReturnPort,
  provideIssueFindPort,
  provideIssueModuleMapPort,
  provideIssueEtaPort,
  provideIssuePorts,
  provideReleasedLineReads,
  provideRequestHeadPort,
  provideRoundFeedbackPort,
} from './issues/index.js';
import {
  broadcastSessionEvent,
  extractStageStatus,
  freshRunnerAvailability,
  gateReasonsForQueuedJobsIn,
  getLoopThresholds,
  insertJobRow,
  jobEventsRetention,
  killGraceMs,
  parkedOnAHuman,
  requestJobKill,
} from './jobs/index.js';
import { landingMapOf, provideLabelPorts, refreshModuleKnowledgeForIssue } from './labels/index.js';
import { lessonsForCase, recordCorrection } from './lessons/index.js';
import { masterAccountsOf } from './master-accounts.js';
import { masterServingOf } from './masters/index.js';
import { deleteMemory } from './memory/index.js';
import { retryRescuesSince } from './metrics/index.js';
import {
  emitNotification,
  projectAdminUserIds,
  projectAdminUserIdsFor,
  resolveNotifications,
} from './notifications/index.js';
import {
  afterOnboardingSubmit,
  onboardingSubmittedIn,
  provideOnboardingPorts,
} from './onboarding/index.js';
import {
  closeOpenRunForIssue,
  getIssueContexts,
  type LiveReachIssue,
  liveReachOfIssues,
  providePipelinePorts,
  shippedReleasesOf,
  triggerPipelineStepManual,
} from './pipeline/index.js';
import {
  policyGapsOf,
  policyRefusal,
  readEffectivePolicy,
  readLandingBranches,
  readProjectDocument,
  readVerifiedJudge,
} from './project-config/index.js';
import {
  declaredIssueSeqs,
  issueRefPattern,
  projectCreatorOf,
  subjectOf,
} from './projects/index.js';
import { provideQuestionnairePorts } from './questionnaires/index.js';
import {
  answerDesignQuestions,
  answeredSince,
  answeredSinceSql,
  answerMergeQuestions,
  askParkQuestion,
  holdsOpenHumanQuestion,
  namedAnswererOf,
  openAskedQuestionIdsOn,
  openParkWaitsOn,
  openQuestionSubjectsOn,
  parkAnswerPorts,
  pendingDesignOfPark,
  personOwesAnAnswer,
  provideQuestionPorts,
  reaskSupersededDesignQuestions,
  settleOpenQuestions,
  voidCancelledRunQuestions,
  voidStewardDecisionsOnMove,
  withdrawParkQuestions,
} from './questions/index.js';
import { setReferenceModule } from './references/index.js';
import {
  approvalAskedSql,
  approvalRequired,
  approvalsOfRuns,
  awaitsProdConfirm,
  commitPlacedOnLanding,
  criteriaWeighingOf,
  deliveryHeadsOf,
  judgedBuildOf,
  landedRecordOf,
  nextDraftVersion,
  parkSentence,
  pendingProdConfirmsOfRuns,
  releaseApproversWaited,
  releasedLineReads,
  releaseEndsRun,
  releaseHoldsOf,
  releaseRunParked,
  releasesCarryingAt,
  settleChangeRequestRelease,
  unobservedBuildOf,
} from './release-batch/index.js';
import {
  changedTracedOf,
  contractAboutRefusal,
  plannedRevisionFor,
  requirementFailReturn,
  requirementIdIn,
  requirementOfIssue,
  rowIn as requirementRowIn,
  requirementStatesOf,
  setRequirementModule,
  tracedCodesOf,
  traceWordingsOf,
} from './requirements/index.js';
import { runnerEventsRetention } from './runners/index.js';
import { latestRunsOfIssues, listRunStanding, runWaitingOf } from './runs/index.js';
import { lastFires, readScheduleStreaks, streakFails } from './schedules/index.js';
import { carryStewardDecision } from './steward/index.js';
import { citedRoomDecision, deliverToDecider } from './support/index.js';
import { provideUploadPorts } from './uploads/index.js';
import {
  buildsWorkflowOf,
  decisionNodeRefusal,
  projectHealthAs,
  proposesWorkflowsOf,
  provideWorkflowHealthPorts,
  provideWorkflowPorts,
  repinGroupsAs,
} from './workflows/index.js';
import { wakeMastersForProject } from './ws/index.js';

/** A cited file larger than this reads as unreadable rather than as missing. */
const OBSERVED_FILE_BYTES = 4_000_000;

/** What the pipeline reads from the modules it may not import. */
function provideWorkPipelinePorts(): void {
  providePipelinePorts({
    insertJobRow,
    wakeMastersForProject,
    resolveSessionSend,
    transitionSessions,
    broadcastSessionEvent,
    getLoopThresholds,
    killGraceMs,
    parkedOnAHuman,
    releaseEndsRun,
    awaitsProdConfirm,
    releaseRunParked: async (runId) => {
      const park = await releaseRunParked(runId);
      return park ? parkSentence(park) : null;
    },
    requestJobKill,
    gateReasonsForQueuedJobsIn,
    readRunGate,
    admittedRunner: ADMITTED_RUNNER,
    usageTotalsByRun,
    usageTotalsForRun,
    deriveSessionFinal,
    stampFinalizeAttempt,
    retentionStatements: {
      job_events: jobEventsRetention,
      agent_session_events: agentSessionEventsRetention,
      runner_events: runnerEventsRetention,
    },
    emitNotification,
    resolveNotifications,
    projectAdminUserIds,
    projectCreatorOf,
    projectAdminUserIdsFor,
    existingProjectHandle,
    resolveProjectHandle,
    retryRescuesSince,
    postIssueNotice,
    postIssueNoticeOnce,
    holdsOpenHumanQuestion,
    personOwesAnAnswer,
    voidCancelledRunQuestions,
    ...parkAnswerPorts,
    refreshModuleKnowledgeForIssue,
    readEffectivePolicy,
    readGates: async (projectId) => (await readProjectDocument(projectId))?.document.gates ?? null,
    policyRefusal,
  });
}

/** Every live run's standing, the recently finished ones and the next cut's version, for Delivery. */
async function deliveryRunsOf(projectId: string, viewer: { userId: string } | null) {
  const page = { limit: RUN_STANDING_LIST_MAX, offset: 0 };
  const [live, finished, drafted] = await Promise.all([
    listRunStanding(projectId, { scope: 'live', ...page }, viewer),
    listRunStanding(projectId, { scope: 'finished', ...page }, viewer),
    nextDraftVersion(projectId),
  ]);
  return { live: live.items, finished: finished.items, drafted };
}

/** One merged issue's live reach from Forge's release records, on its project's promoted branch. */
async function liveReachForIssue(issue: LiveReachIssue & { projectId: string }) {
  const promoted = (await readLandingBranches(issue.projectId)).promoted;
  return (await liveReachOfIssues(issue.projectId, [issue], promoted)).get(issue.id) ?? null;
}

/** The issue kernel's one-purpose ports, and the beta port's reach into the design context (ISS-982). */
function provideIssueSidePorts(): void {
  provideCleanupLandingPort({ cleanupOwesLandingCheck });
  provideFailReturnPort({ requirementFailReturn });
  provideBetaProvenancePort({
    betaKeysOfIssue: async (issueId) => betaKeysOf(issueId, await feedbackIdsRoutingTo(issueId)),
  });
  provideRoundFeedbackPort({ joinRoundToSpecFeedback, linkIssueToFeedback });
  provideBetaPortPorts({
    createFeedback,
    triageOutcomesOf,
    feedbackIdOfSeq,
    attachToFiled,
    noteOnFeedback: (input) => sendFeedbackMessage({ ...input, audience: 'internal' }),
  });
  provideIssueFindPort({ issueIdsFound: issueIdsThroughFind });
  provideIssueModuleMapPort({ landingMapOf });
  provideRequestHeadPort({
    requestHeadOf: (projectId, head, landing) =>
      readMergedHead(
        async (a, b) => (await resolveSourceHost(projectId, 'kernel')).sameTree(a, b),
        head,
        landing,
      ),
  });
}

/** What Needs you and the Delivery overview read from later contexts (`development/ports.ts`). */
function provideWorkDevelopmentPorts(): void {
  provideDevelopmentPorts({
    designHealthOf: projectHealthAs,
    designRepinsOf: repinGroupsAs,
    releaseApprovalsOfRuns: approvalsOfRuns,
    releaseConfirmsOfRuns: pendingProdConfirmsOfRuns,
    deliveryRunsOf,
    masterAccountsOf: async (projectId) => (await masterAccountsOf(projectId)).accounts,
    emitNotification,
  });
}

export function provideWorkPorts(): void {
  provideWorkPipelinePorts();

  provideReleasedLineReads(releasedLineReads);
  provideCommitPlacement({ commitPlacedOnLanding });
  // the table's ETA cell reads each issue's p50; the Overdue filter and order read the same moment
  provideIssueEtaPort({
    etaOf: async (projectId, now) =>
      new Map(
        (await readProjectForecast(projectId, now)).issues.flatMap(({ issueId, forecast }) =>
          forecast.kind === 'forecast' ? [[issueId, forecast.p50At] as const] : [],
        ),
      ),
  });
  provideIssuePorts({
    projectCreatorOf,
    keepCorrection: recordCorrection,
    lessonsForCase,
    settleOpenQuestions,
    withdrawParkQuestions,
    voidStewardDecisionsOnMove,
    openParkWaitsOn,
    holdsOpenHumanQuestion,
    namedAnswererOf,
    personOwesAnAnswer,
    askParkQuestion,
    pendingDesignOfPark,
    answerMergeQuestions,
    openAskedQuestionIdsOn,
    openQuestionSubjectsOn: (issueId) => openQuestionSubjectsOn(issueId),
    answeredSince,
    answeredSinceSql,
    postIssueNotice,
    readProjectDocument,
    readJudge: (projectId) => readVerifiedJudge(projectId),
    masterServingOf,
    changedTracedOf,
    readLandingBranches,
    settleChangeRequestRelease,
    issueRefPattern,
    declaredIssueSeqs,
    subjectOf,
    liveReachForIssue,
    judgedBuildOf,
    criteriaWeighingOf,
    unobservedBuildOf,
    releasesCarryingAt,
    deliveryHeadsOf,
    getLoopThresholds,
    extractStageStatus,
    freshRunnerAvailability,
    usageSessionMatch,
    usageTotalsSelection,
    emptyUsageTotals: EMPTY_USAGE_TOTALS,
    fireOfCaller,
    chatDoorOfToken,
    issueDeleteRefusal,
    buildsWorkflowOf,
    settlingContractVersion,
    proposesWorkflowsOf,
    requirementOfIssue,
    traceWordingsOf,
    tracedCodesOf,
    shippedReleaseOf: async (projectId, issueId) =>
      (await shippedReleasesOf(projectId, [issueId])).get(issueId) ?? null,
    releaseHoldsOf,
    landedRecordOf,
    plannedRevisionFor,
    approvalRequired,
    approvalAskedSql,
    releaseApproversWaited,
    policyGapsOf,
    contractDrift: async (issue, landed) =>
      landingDriftRefusal(landed, await landingWorld(issue, landed)),
    contractLag: landingLagRefusal,
    contractAboutRefusal,
    adoptionRecord: (projectId, refs) => readAdoptionRecord(projectId, refs),
    guideRef,
    deleteMemory,
    getStorage,
    isEnoent,
    resolveSourceHost,
    isSourceHostUnavailable: (err): err is SourceHostUnavailable =>
      err instanceof SourceHostUnavailable,
    readStorefrontDrafts,
    handoffContextsOf: (projectId, issueId) =>
      getIssueContexts({ projectId, issueId, kind: 'handoff', limit: 200, orderDir: 'asc' }),
    closeOpenRunForIssue,
    triggerPipelineStepManual,
    fastLaneMergeRefusal,
    recordMergeCheckCleanup,
  });
  provideIssueSidePorts();

  provideAutomationPorts({
    lastFires,
    readScheduleStreaks,
    streakFails,
  });

  provideCommentPorts({
    requirementRowIn,
    feedbackRowIn,
    designNodeRefusal: decisionNodeRefusal,
  });

  provideWorkflowPorts({
    projectAgentOf: async (tx, projectId) => (await resolveProjectHandle(tx, projectId)).userId,
    changedTracedOf,
    requirementStatesOf,
    answerDesignQuestions,
    reaskSupersededDesignQuestions,
    repositoryOf: async (projectId) => {
      const { defaultBranch } = await readLandingBranches(projectId);
      if (!defaultBranch) {
        return {
          unreadable:
            'the project document declares no default branch, so there is no landing branch an observed commit can be checked against',
        };
      }
      let host: Awaited<ReturnType<typeof resolveSourceHost>>;
      try {
        host = await resolveSourceHost(projectId, 'kernel');
      } catch (err) {
        if (err instanceof SourceHostUnavailable) return { unreadable: err.message };
        throw err;
      }
      return {
        branch: defaultBranch,
        contains: (sha) => host.branchContains(defaultBranch, sha),
        readFile: (path, sha) => host.readFile(path, sha, OBSERVED_FILE_BYTES),
      };
    },
  });

  provideWorkDevelopmentPorts();

  provideWorkflowHealthPorts({
    openFeedbackOf: async (viewer, projectId) => {
      const read = await listFeedbackAs(viewer, projectId, {
        phases: ['new', 'triaged', 'planned', 'reopened'],
      });
      if (!read.ok) {
        throw new Error(
          `workflow health: the feedback list refused its own phase read (${read.refusals.map((r) => r.code).join(', ')})`,
        );
      }
      // one report per root: a duplicate marks a design only through its original
      return read.list.feedback.filter(countsAsReport);
    },
    latestRunsOf: (viewer, projectId, issueIds) =>
      latestRunsOfIssues(projectId, issueIds, { userId: viewer.userId }),
  });

  provideLabelPorts({ listFeedbackAs, setRequirementModule, setReferenceModule });

  provideOnboardingPorts({ runWaitingOf });

  provideQuestionnairePorts({
    appendMessagesIn,
    handleForProject,
    openOrExtendWindow,
    announceConversationChange: (conversationId, data) =>
      publishToConversationReaders(conversationId, { event: WEB_CONVERSATION_EVENT, data }),
    onSubmittedIn: onboardingSubmittedIn,
    afterSubmit: afterOnboardingSubmit,
  });

  provideQuestionPorts({
    deliverToDecider,
    carryStewardDecision,
    decideChannelGate,
    doorOfRequest: (c) => doorOf(tokenIdOf(c)),
    doorOfToken: doorOf,
    conversationTurnOf: (metadata) => {
      const marked = (metadata as Record<string, unknown> | null)?.[CONVERSATION_AGENT_MARKER];
      return marked === undefined || marked === null
        ? null
        : { meta: readConversationAgentMeta(metadata) };
    },
    requirementIdIn,
    contractAboutRefusal,
    citedDecision: citedRoomDecision,
    recordModelCallUsage,
  });

  provideUploadPorts({ persistConversationAttachment, feedbackAttachmentOf });
}
