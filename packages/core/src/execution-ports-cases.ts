// What a person waits on a master for, read for its pass (`masters/owed.ts`): a case waiting on it
// (ISS-1536 phase 3), and the rule findings the daily run owes it. Composed here, the one place `masters`
// is given what `support`, `cases` and `knowledge` hold; split out of `execution-ports.ts` to hold its length.

import { casesOwedMaster } from './cases/index.js';
import { parksAnsweredByComment, staleIssuesOf } from './issues/index.js';
import { readRuleLedgerCheck } from './knowledge/index.js';
import type { MastersPorts } from './masters/index.js';
import {
  roomAsksOwed,
  roomMessagesOwed,
  ruleFindingsOwed,
  workOrdersOwed,
} from './support/index.js';

export const casesOwedPorts: Pick<
  MastersPorts,
  'casesOwed' | 'roomAsksOwed' | 'ruleFindingsOwed' | 'staleWorkOwed' | 'parkAnswersOwed'
> = {
  casesOwed: (projectId) => casesOwedMaster(projectId),
  // a work order a room agent filed is owed on the same list as a question, told apart by `order` (ISS-1785)
  roomAsksOwed: async (projectId) => [
    ...(await roomAsksOwed(projectId)),
    // a message core named this master the owner of, in a room it voices (ISS-1885)
    ...(await roomMessagesOwed(projectId)).map((m) => ({
      id: m.id,
      rid: m.rid,
      thread: m.thread,
      question: m.text,
      sinceMs: m.sinceMs,
      heard: { author: m.author, messageId: m.messageId, chooser: m.owner.chooser === true },
    })),
    ...(await workOrdersOwed(projectId)).map((o) => ({
      id: o.id,
      rid: o.rid,
      thread: o.thread,
      question: o.work,
      sinceMs: o.sinceMs,
      order: { resumed: o.resumed, issueId: o.issueId },
    })),
  ],
  parkAnswersOwed: (projectId) => parksAnsweredByComment(projectId),
  staleWorkOwed: async (projectId) =>
    (await staleIssuesOf(projectId)).map((s) => ({
      issueId: s.issueId,
      key: s.key,
      status: s.status,
      hours: s.hours,
      lastActivityAt: s.lastActivityAt,
      holder: s.holder.label,
    })),
  ruleFindingsOwed: async (projectId) =>
    ruleFindingsOwed(projectId, await readRuleLedgerCheck(projectId)),
};
