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
  roomPromisesOwed,
  ruleFindingsOwed,
} from './support/index.js';

export const casesOwedPorts: Pick<
  MastersPorts,
  'casesOwed' | 'roomAsksOwed' | 'ruleFindingsOwed' | 'staleWorkOwed' | 'parkAnswersOwed'
> = {
  casesOwed: (projectId) => casesOwedMaster(projectId),
  roomAsksOwed: async (projectId) => [
    ...(await roomAsksOwed(projectId)),
    // a promise the master made in a room thread, past its time and not yet kept by a delivered post (ISS-1885)
    ...(await roomPromisesOwed(projectId)).map((p) => ({
      id: p.id,
      rid: p.rid,
      thread: p.thread,
      question: p.what,
      sinceMs: p.sinceMs,
      promise: true as const,
    })),
    // a message in a room this master voices, which core woke it for (ISS-1885)
    ...(await roomMessagesOwed(projectId)).map((m) => ({
      id: m.id,
      rid: m.rid,
      thread: m.thread,
      question: m.text,
      sinceMs: m.sinceMs,
      heard: { author: m.author, messageId: m.messageId, edit: m.edit, basis: m.basis },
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
