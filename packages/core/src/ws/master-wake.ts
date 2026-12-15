import type { FeedbackSeverity } from '@forge/contracts/feedback';
import { TAKEABLE_STATUSES } from '@forge/contracts/issue-machine';
import { masterCharterPath } from '@forge/contracts/master-standing';
import type { IssueStatus } from '../db/schema.js';
import { confirmsOwedByShip } from '../feedback/index.js';
import { issuesSettledBy } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { deviceRoom, roomManager } from '../lib/rooms.js';
import { consume } from '../outbox/index.js';
import { projectDeviceIds } from '../runners/index.js';

/** Every status a master can take work from, plus the two it reads to decide (promote, release). */
const MASTER_WAKE_STATUSES: readonly IssueStatus[] = [
  ...TAKEABLE_STATUSES,
  'draft',
  'awaiting_release',
];

// a wake names what fired it, and the runner (`runner-daemon/src/wake_source.rs:WakeSource`) refuses one it does not know by name, so a source added here without its reader is a loud line on the box, never a dropped signal
export const MASTER_WAKE_SOURCES = [
  'issue',
  'answer',
  'channel',
  'ecosystem_build',
  'workflow_design',
  'comment',
  'requirement',
  'feedback',
  'steward',
  'agent_ask',
] as const;
type MasterWakeSource = (typeof MASTER_WAKE_SOURCES)[number];

export async function wakeMastersForProject(args: {
  projectId: string;
  issueId: string | null;
  status: IssueStatus;
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'issue',
    issueId: args.issueId,
    status: args.status,
    // A pointer, not the charter itself (ISS-1313) — a reader taking only `projectId` is unaffected.
    charter: masterCharterPath(args.projectId),
  });
}

/**
 * Publish one `master.wake` per box because a question this project was
 * waiting on has been answered.
 */
async function wakeMastersForAnswer(args: {
  projectId: string;
  questionId: string;
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'answer',
    issueId: null,
    questionId: args.questionId,
  });
}

async function wakeMastersForChannel(
  projectId: string,
): Promise<{ boxes: number; delivered: number }> {
  return publishWake(projectId, { projectId, source: 'channel' });
}

/** A builder run was opened for this project (a join or a push), and its master owes it (ISS-39). */
async function wakeMastersForBuild(
  projectId: string,
): Promise<{ boxes: number; delivered: number }> {
  return publishWake(projectId, { projectId, source: 'ecosystem_build' });
}

/** The approver decided a design this project proposed: an approve unblocks its builds, a return owes a revision (`workflows/owed-designs.ts`). */
async function wakeMastersForDesign(args: {
  projectId: string;
  workflowId: string;
  decision: 'approve' | 'return';
  issueId: string | null;
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'workflow_design',
    workflowId: args.workflowId,
    decision: args.decision,
    issueId: args.issueId,
  });
}

/** A person commented on one of this project's issues, and its master owes the thread a reply. */
async function wakeMastersForComment(args: {
  projectId: string;
  issueId: string;
  commentId: string;
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'comment',
    issueId: args.issueId,
    commentId: args.commentId,
  });
}

/** A requirement was agreed, or re-agreed at a new head, and its master owes the breakdown; or an agent's revision was returned, and its master owes the revise. */
async function wakeMastersForRequirement(args: {
  projectId: string;
  requirementId: string;
  key: string;
  revision: number;
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'requirement',
    requirementId: args.requirementId,
    key: args.key,
    revision: args.revision,
  });
}

async function wakeMastersForFeedback(args: {
  projectId: string;
  feedbackId: string;
  severity: FeedbackSeverity;
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'feedback',
    feedbackId: args.feedbackId,
    severity: args.severity,
  });
}

/**
 * A release shipped an item an agent of this project reported: an agent has no bell, so the master
 * that acts for it is asked to confirm or reopen the fix (REQ-66 BC-8). The durable half is
 * `masters/owed.ts` confirms, read on the next box sweep, so `source` stays `feedback`, which every
 * runner already reads.
 */
async function wakeMastersForConfirm(args: {
  projectId: string;
  feedbackId: string;
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'feedback',
    feedbackId: args.feedbackId,
    owes: 'confirm',
  });
}

/**
 * The steward asks the master to act on an item (REQ-48 BC-5): no master serves it, or its act is
 * overdue. The durable half is `masters/owed.ts` stewardAsks, read on the next box sweep.
 */
export async function wakeMastersForSteward(args: {
  projectId: string;
  subjectKey: string;
  ask: string;
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'steward',
    subjectKey: args.subjectKey,
    ask: args.ask,
  });
}

/**
 * A case holds a master's seat (ISS-1536 phase 3): a wait named it, or its follow-up time came due.
 * The wake keeps the source `agent_ask` the runner already reads: a case is a person's need carried
 * by a room agent, and the wake only brings the sweep sooner. What the master owes, and which case, is
 * read by core on that sweep (`masters/owed-cases.ts`).
 */
async function wakeMastersForCase(args: {
  projectId: string;
  caseId: string;
  why: 'waiting' | 'follow_up';
}): Promise<{ boxes: number; delivered: number }> {
  return publishWake(args.projectId, {
    projectId: args.projectId,
    source: 'agent_ask',
    caseId: args.caseId,
    why: args.why,
  });
}

async function publishWake(
  projectId: string,
  data: { projectId: string; source: MasterWakeSource } & Record<string, unknown>,
): Promise<{ boxes: number; delivered: number }> {
  try {
    const deviceIds = await projectDeviceIds(projectId);
    let delivered = 0;
    for (const id of deviceIds) {
      delivered += roomManager.publish(deviceRoom(id), { event: 'master.wake', data });
    }
    if (delivered > 0) {
      logger.debug({ ...data, delivered }, 'master.wake published');
    } else {
      // ISS-1122 — published and acted on are different facts, and this room has no buffer and no
      // replay, so a wake nobody received is the one observable moment of an issue nothing on this
      // project will pick up.
      logger.warn(
        { ...data, boxes: deviceIds.length },
        'master.wake reached no listener — nothing on this project consumed it',
      );
    }
    return { boxes: deviceIds.length, delivered };
  } catch (err) {
    logger.warn({ err, projectId }, 'master.wake could not be published');
    return { boxes: 0, delivered: 0 };
  }
}

/**
 * Wake a project's boxes when an issue arrives at, or returns to, a status
 * that means there is something to look at.
 */
export function registerMasterWakeSubscribers(): void {
  consume('issue.transitioned', {
    name: 'master-wake',
    handle: async (p) => {
      if (!MASTER_WAKE_STATUSES.includes(p.to)) return;
      await wakeMastersForProject({ projectId: p.projectId, issueId: p.id, status: p.to });
    },
  });

  // landed work the wedge pass left moves no status, so no transition wakes anyone: the master owes
  // its move to awaiting_release, and `masters/owed.ts` names it on the sweep this wake brings
  consume('issue.landedWorkLeft', {
    name: 'master-wake',
    handle: async (p) => {
      await wakeMastersForProject({
        projectId: p.projectId,
        issueId: p.issueId,
        status: 'in_progress',
      });
    },
  });

  consume('issue.created', {
    name: 'master-wake',
    handle: async (p) => {
      if (!MASTER_WAKE_STATUSES.includes(p.status)) return;
      await wakeMastersForProject({ projectId: p.projectId, issueId: p.issueId, status: p.status });
    },
  });

  consume('workflow.designDecided', {
    name: 'master-wake',
    handle: async (p) => {
      await wakeMastersForDesign(p);
    },
  });

  consume('channel.documentPublished', {
    name: 'master-wake',
    handle: async (p) => {
      for (const side of p.to) await wakeMastersForChannel(side);
    },
  });

  consume('channel.threadHeld', {
    name: 'master-wake',
    handle: async (p) => {
      for (const side of p.parties) await wakeMastersForChannel(side);
    },
  });

  // The answer's own transaction wrote the event, so a wake is never lost to a crash after commit.
  consume('question.answered', {
    name: 'master-wake',
    handle: async (p) => {
      await wakeMastersForAnswer({ projectId: p.projectId, questionId: p.questionId });
    },
  });

  // The approval settled these waits in its own transaction; each issue it released is woken by name.
  consume('contract.versionApproved', {
    name: 'master-wake',
    handle: async (p) => {
      const released = await issuesSettledBy({
        providerProjectId: p.projectId,
        contractSlug: p.contractSlug,
        version: p.version,
      });
      for (const r of released) {
        if (r.held || !MASTER_WAKE_STATUSES.includes(r.status as IssueStatus)) continue;
        await wakeMastersForProject({
          projectId: r.projectId,
          issueId: r.issueId,
          status: r.status as IssueStatus,
        });
      }
    },
  });

  consume('requirement.agreed', {
    name: 'master-wake',
    handle: async (p) => {
      await wakeMastersForRequirement(p);
    },
  });

  // an agent's returned revision is its master's to revise, so it wakes the same door an agree does
  // and the sweep reads it from `requirements/owed-revisions.ts`; a person's own draft waits on them
  consume('requirement.returned', {
    name: 'master-wake',
    handle: async (p) => {
      if (p.authorAgency !== 'agent') return;
      await wakeMastersForRequirement(p);
    },
  });

  // only a master's seat is woken: the owner reads his list in the web, and a room agent holds its
  // own turn; the master seat of a peer project is that project's master
  consume('case.seatWoken', {
    name: 'master-wake',
    handle: async (p) => {
      if (p.seat.role !== 'master' && p.seat.role !== 'peer_master') return;
      await wakeMastersForCase({ projectId: p.seat.projectId, caseId: p.caseId, why: p.why });
    },
  });

  // a room session's direct question to a master (ISS-1678): the wake only brings the sweep sooner,
  // what the master owes is read by core on it (`support/room-ask-owed.ts`)
  consume('roomAsk.asked', {
    name: 'master-wake',
    handle: async (p) => {
      await publishWake(p.projectId, {
        projectId: p.projectId,
        source: 'agent_ask',
        askId: p.askId,
      });
    },
  });

  // a room agent's work order for this project's hands (ISS-1785): the wake brings the sweep sooner, what
  // the hands owe is read from the ledger (`support/work-order-store.ts`)
  consume('workOrder.filed', {
    name: 'master-wake',
    handle: async (p) => {
      await publishWake(p.projectId, {
        projectId: p.projectId,
        source: 'agent_ask',
        orderId: p.orderId,
      });
    },
  });

  consume('feedback.filed', {
    name: 'master-wake',
    handle: async (p) => {
      // every filed item is owed to the master whatever its severity (`feedback/owed-triage.ts`)
      await wakeMastersForFeedback(p);
    },
  });

  // the release that ships an agent's item wakes the master of the project it reported from, which
  // confirms for it, as an accepted release wakes the master that merges it
  consume('release.shipped', {
    name: 'master-wake',
    handle: async (p) => {
      for (const owed of await confirmsOwedByShip(p.issueIds)) {
        await wakeMastersForConfirm({ projectId: owed.reportedFrom, feedbackId: owed.feedbackId });
      }
    },
  });

  consume('contract.requested', {
    name: 'master-wake',
    handle: async (p) => {
      await wakeMastersForRequirement(p);
    },
  });

  consume('ecosystem.buildOwed', {
    name: 'master-wake',
    handle: async (p) => {
      await wakeMastersForBuild(p.projectId);
    },
  });

  // only a person's comment wakes: a master's own reply is agent-authored, so it can never
  // wake the master that wrote it, whatever status the issue is at.
  consume('comment.created', {
    name: 'master-wake',
    handle: async (p) => {
      if (p.authored !== 'human') return;
      await wakeMastersForComment({
        projectId: p.projectId,
        issueId: p.issueId,
        commentId: p.commentId,
      });
    },
  });
}
