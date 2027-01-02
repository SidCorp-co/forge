// A Rocket.Chat support group answered by a session Forge manages (REQ-75). The design and its
// setup: `docs/proposals/rocketchat-support-session.md`.

import {
  provideRoomDirectTurn,
  provideSendRefusedListener,
  provideTerminalSessionBridge,
} from '../agent-sessions/index.js';
import {
  provideChannelAgentQuestions,
  provideOwnerRound,
  provideSpeakerLinkedListener,
} from '../assistant/index.js';
import { provideRoomReceiverEnd } from '../conversations/index.js';
import {
  provideAgentProjectsGate,
  provideAgentSwitchGate,
  provideBriefGrantGate,
  provideConnectionLive,
  provideDeciderReply,
  provideRoomProbe,
  provideSupportRoomHandler,
} from '../integrations/rocketchat/index.js';
import { provideAccountGrants } from '../lib/authz.js';
import { logger } from '../lib/logger.js';
import { onBoxListening } from '../lib/ws-listening.js';
import { consume } from '../outbox/index.js';
import { provideDeciderRoomLanguage } from '../questions/index.js';
import { agentProjectsGate } from './agent-projects.js';
import { briefGrantRefusals } from './brief-grant.js';
import { registerSupportCaseAnswer } from './case-answer.js';
import { sweepStrandedAnswers } from './case-answer-sweep.js';
import { repointVoicedRoomCases } from './case-repoint.js';
import { resumeCollected } from './collect.js';
import { deciderRoomLanguage } from './decider-room-language.js';
import { sendDirectTurn } from './direct-turn.js';
import { deliverWaiting, drainSupportRooms } from './dispatch.js';
import { expireSupportFixes } from './fixes.js';
import { handleSupportMessage } from './inbound.js';
import { INJECT_INTENT, onInjectRefused, settleInjects } from './inject.js';
import { flagCommentPromise, retryLatePromises } from './late-promise.js';
import { recoverLostTurns } from './lost-turns.js';
import { carryVoicedRoomBacklogs } from './master-voice-backlog.js';
import { sweepStaleNotes } from './master-voice-stale.js';
import { handOwnerNotice, lapseOwnerNotice, ownerBellOf } from './owner-notice.js';
import { ownerRoundPort } from './owner-round.js';
import { sweepOwnerWaits } from './owner-wait-surface.js';
import { tellAllPromises } from './promise-watch.js';
import { handQuestionToChannelAgent } from './question-task.js';
import { onReceiverEnded, receiveOwed } from './receiver.js';
import { registerWaitSettle } from './receiver-wait-settle.js';
import { registerSupportReplay } from './reply-replay-release.js';
import { registerSupportResults, tellAllResults } from './result.js';
import { roomAccountGrant } from './room-grant.js';
import { hearBoundRooms, owedAfterRedial } from './room-hearing.js';
import { takeRoomProbe } from './room-probe.js';
import { superviseRoomSessions } from './room-session-watch.js';
import { SUPPORT_SESSION_MARKER } from './rooms.js';
import { tellSlotFilled } from './secret-receipts.js';
import { tellLinked } from './speaker-link.js';
import { wakeOnStalls } from './stall-wake.js';
import { agentSwitchGate } from './switches.js';
import { onSupportTurnEnded } from './turn-end.js';
import { takeThreadReply } from './venue-asks.js';
import { fireWaitReminders } from './wait-reminder.js';
import { warmColdRooms, warmProjectRooms, warmRoomsOfDevice } from './warm.js';

export { forgeAuditTool } from './audit-tool.js';
export { caseConsolidationTimer } from './case-consolidation.js';
export { type CaseUntoldRow, casesUntold } from './case-untold.js';
export { chatNamesOfProject } from './chat-names.js';
export { classifyCommand } from './command-class.js';
export { projectReadBox, runOpsCall, secretEnvOf, withoutSecrets } from './declared-read.js';
export { mountSupportDoors } from './doors.js';
export { forgetMemberships } from './health.js';
export { provideSupportLivePorts } from './live-ports.js';
export { masterProductDebtOwed } from './master-product-debt.js';
export { roomPromisesOwed } from './master-promise.js';
export { askedOf } from './master-voice-asked.js';
export { openAsksOutsideOwed } from './master-voice-asked-open.js';
export {
  carryDroppedNotesToMasters,
  moveCheckNoticesToTheirProjects,
} from './master-voice-notes.js';
export { roomMessagesOwed } from './master-voice-owed.js';
export { pushedAt, pushedContextOf, pushedContextsOf } from './master-voice-push.js';
export { escalateStaleNotes } from './master-voice-stale.js';
export { OVERDUE_AFTER_MS, recordStatusDue, STATUS_DUE_AFTER_MS } from './master-voice-status.js';
export { roomWriterUserId } from './ops-asker.js';
export { STALE_DIGEST_WINDOW_MS } from './owner-notice-window.js';
export { ownerWaitsPastADay } from './owner-wait-day.js';
export { debtLine, type ProductDebt } from './product-debt.js';
export { type ProductDebtPage, readProductDebtList } from './product-debt-list.js';
export { readProductDebt } from './product-debt-read.js';
export { deliverToDecider } from './product-decider-delivery.js';
export { type RelayedWords, relayedInto } from './relayed-read.js';
export { judgeSelfAudit, keepSelfAudit } from './reply-audit/self-audit.js';
export { replyMetricsLineOf } from './reply-metrics.js';
export { provideSupportReplayPorts } from './reply-replay-ports.js';
export { replayExport } from './reply-replay-release.js';
export { replayViewOfRun } from './reply-replay-store.js';
export { projectRequestSlips } from './request-slips.js';
export { SUPPORT_REST_CARDS } from './rest-cards.js';
export { roomAgentAbsence } from './room-agent-seat.js';
export { roomConductLines } from './room-conduct.js';
export { citedRoomDecision } from './room-decisions.js';
export { forgeRoomsTool } from './room-setup-tool.js';
export { unprovenRoomsOf } from './room-unproven.js';
export { unhandledRoomMessagesOwed } from './rooms-unhandled.js';
export { supportRoutes } from './routes.js';
export { RULE_CARD_RULE, ruleCheckOf, ruleFindingsOwed } from './rule-findings.js';
export { readSecretSlots } from './secret-page.js';
export { forgeSupportTool, SUPPORT_TOOL_READS } from './tool.js';
/**
 * What a recorded item or a release came to, and each promise an environment answered (ISS-1012),
 * handed on to the sessions owed it (a process timer).
 */
export async function followSupportResults(): Promise<void> {
  await tellAllResults();
  await tellAllPromises();
  // work that stands still past its threshold goes to the room agent, no one asking (ISS-1517)
  await wakeOnStalls();
}

/**
 * The scheduled checks sweep (a process timer, every minute): each
 * project's morning reminder of what waits on a person (ISS-1343), and the prompt of a wait on
 * the owner into his technical thread (ISS-1609).
 */
export async function fireScheduledChecks(): Promise<void> {
  await fireWaitReminders();
  // a wait on the owner reaches his technical thread soon after it begins, not only in the morning (ISS-1609)
  await sweepOwnerWaits();
  // a carried note a master never answered is put to the owner once it outlives the bound (ISS-1965)
  await sweepStaleNotes();
}

/**
 * The lost-turn recovery sweep (a process timer, also run at boot) and, with it, a master's answer that
 * never reached its asking thread handed on, once per case (ISS-1609).
 */
export async function recoverLostWork(): Promise<void> {
  await recoverLostTurns();
  await sweepStrandedAnswers();
  // a room session down, or a message left unanswered past its minutes, is restarted (ISS-1678)
  await superviseRoomSessions();
  await repointVoicedRoomCasesEachSweep();
}

let backlogCarriedAtBoot = false;

/**
 * The cases a room's agent held, carried to the master of every voiced room on each sweep, so a room
 * switched after boot is drained at the next tick and not at the next message (ISS-1885, REQ-128 BC-14).
 * Idempotent: it takes a wait on a room agent this voiced room's spoke last in, or one its project no
 * longer has, never a master's own while an agent answers (`case-repoint.ts`, `cases/repoint.ts`). The
 * members' messages the old bot never answered are carried once per process.
 */
async function repointVoicedRoomCasesEachSweep(): Promise<void> {
  await repointVoicedRoomCases();
  if (backlogCarriedAtBoot) return;
  backlogCarriedAtBoot = true;
  // and a member message its old bot never answered becomes owed to the master as a new one is (BC-14)
  await carryVoicedRoomBacklogs();
}

export { incidentsOwedTo } from './room-incident-note.js';
export { tellUntoldIncidents } from './room-incident-tell.js';

export {
  expireSupportFixes,
  fireWaitReminders,
  handOwnerNotice,
  lapseOwnerNotice,
  ownerBellOf,
  recoverLostTurns,
  retryLatePromises,
  tellAllResults,
  wakeOnStalls,
  warmColdRooms,
};

/**
 * The recovery sweep (a process timer): a message written into a turn the box did not take waits
 * again and goes at once, and a room still holding a message no turn took is offered one. On the
 * live path nothing waits for it.
 */
export async function recoverSupportRooms(): Promise<void> {
  await resumeCollected().catch((err) =>
    logger.error(
      { err },
      'support: collected messages whose turn never started were not queued again',
    ),
  );
  await receiveOwed();
  for (const roomId of await settleInjects()) await deliverWaiting(roomId);
  await drainSupportRooms();
}

/**
 * The group's messages to its handler, a turn's end to the next waiting messages, a write the box
 * refused back to the room, the binding door's switch question, and a box coming back to the turns
 * core lost while it was away (ISS-850); once at boot.
 */
export function registerSupportRooms(): void {
  provideSupportRoomHandler({ handle: handleSupportMessage });
  provideConnectionLive((connectionId) => {
    owedAfterRedial(connectionId);
    void hearBoundRooms().catch((err) =>
      logger.error({ err, connectionId }, 'support: hearing the rooms after a redial failed'),
    );
  });
  provideDeciderReply(takeThreadReply);
  provideRoomProbe(takeRoomProbe);
  provideDeciderRoomLanguage(deciderRoomLanguage);
  // a group an outside bot answers joins the channel agent only through its switch (REQ-77 BC-16)
  provideAgentSwitchGate(agentSwitchGate);
  provideAgentProjectsGate(agentProjectsGate);
  // a persona and its grants never state two rules for who agrees to one act (REQ-90 BC-11)
  provideBriefGrantGate({ refusals: briefGrantRefusals });
  provideTerminalSessionBridge(SUPPORT_SESSION_MARKER, onSupportTurnEnded);
  provideRoomReceiverEnd(onReceiverEnded);
  provideSendRefusedListener(INJECT_INTENT, onInjectRefused);
  // a direct message to a room's session runs as its room's turn, as the sender (ISS-950)
  provideRoomDirectTurn(SUPPORT_SESSION_MARKER, sendDirectTurn);
  // a room's account drives a box on its room's project, and holds nothing else (ISS-1394)
  provideAccountGrants(roomAccountGrant);
  // a link confirmed on the link page is told to the sessions of the rooms its account wrote in
  provideSpeakerLinkedListener(tellLinked);
  // a project's parked question goes to its channel agent as a task, never into a room (ISS-873)
  provideChannelAgentQuestions(handQuestionToChannelAgent);
  // a round its project's owner is asked goes to the project's thread of the shared room (ISS-1627)
  provideOwnerRound(ownerRoundPort);
  onBoxListening(() => {
    void recoverLostTurns().catch((err) =>
      logger.error({ err }, 'support: recovering lost turns on a box reconnect failed'),
    );
  });
}

/**
 * A recorded item's result handed to the session once it is final, never progress (BC-15 r6); a room
 * declared and warmed the moment its binding is saved (BC-10, BC-11); and every room a box serves
 * warmed when that box comes online (BC-11).
 */
export function registerSupportConsumers(): void {
  registerSupportResults();
  registerWaitSettle();
  // a master's say in a case reaches the thread its room agent asked from (ISS-1606)
  registerSupportCaseAnswer();
  // a release reaching production, handed to each opted-in room's agent (ISS-854)
  // a release that touched a room agent file replays its replies over the stored fixtures (ISS-1528)
  registerSupportReplay();
  // a secret a thread asked for, told there once its slot holds a value (ISS-1348)
  consume('secret.slotFilled', { name: 'support-secret-receipts', handle: tellSlotFilled });
  consume('comment.created', {
    name: 'late-promise',
    handle: async (p) => {
      await flagCommentPromise(p);
    },
  });
  consume('integration.changed', {
    name: 'support-rooms',
    handle: async (p: { projectId: string }) => {
      await warmProjectRooms(p.projectId);
    },
  });
  consume('device.pushed', {
    name: 'support-rooms',
    handle: async (p: {
      deviceId: string | null;
      event: string;
      data: Record<string, unknown>;
    }) => {
      if (p.deviceId && p.event === 'device.status' && p.data.status === 'online') {
        await warmRoomsOfDevice(p.deviceId);
      }
    },
  });
}
export {
  type OwnerAskSummary,
  ownerAskSummaryOf,
  projectsWithIssueMoves,
  projectsWithOwnerAsks,
} from './owner-ask-summary.js';
