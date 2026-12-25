// What a person waits on a master for, read for its pass (`masters/owed.ts`): a case waiting on it
// (ISS-1536 phase 3), and the rule findings the daily run owes it. Composed here, the one place `masters`
// is given what `support`, `cases` and `knowledge` hold; split out of `execution-ports.ts` to hold its length.

import { casesOwedMaster } from './cases/index.js';
import { idleStretchOf } from './idle-master-sweep.js';
import { parksAnsweredByComment, staleIssuesOf, unaskedPersonWaitsOf } from './issues/index.js';
import { readRuleLedgerCheck } from './knowledge/index.js';
import type { MastersPorts, RoomAskOwed } from './masters/index.js';
import { questionsOwedToPerson } from './questions/index.js';
import {
  askedOf,
  OVERDUE_AFTER_MS,
  openAsksOutsideOwed,
  pushedContextOf,
  recordStatusDue,
  roomMessagesOwed,
  roomPromisesOwed,
  ruleFindingsOwed,
  STATUS_DUE_AFTER_MS,
} from './support/index.js';

/** Each message heard in a voiced room, with the thread context pushed once per thread (ISS-1885). */
async function heardWithContext(projectId: string) {
  const pushed = new Map<string, ReturnType<typeof pushedContextOf>>();
  const out: RoomAskOwed[] = [];
  const owed = await roomMessagesOwed(projectId);
  const askedOfOwed = await askedOf(owed.filter((m) => !m.answeredBy));
  // the wait past the status mark is a fact on the record, read by the room's latency bars
  await recordStatusDue(owed.filter((m) => !askedOfOwed.has(m.id) && !m.answeredBy));
  for (const m of owed) {
    const at = `${m.rid}\u0000${m.thread}`;
    if (!pushed.has(at)) pushed.set(at, pushedContextOf(projectId, m.rid, m.thread));
    const asked = askedOfOwed.get(m.id);
    const pushedHere = await pushed.get(at);
    out.push({
      id: m.id,
      rid: m.rid,
      thread: m.thread,
      question: m.text,
      sinceMs: m.sinceMs,
      heard: {
        author: m.author,
        messageId: m.messageId,
        edit: m.edit,
        ...(m.basis ? { basis: m.basis } : {}),
        ...(pushedHere ? { pushed: pushedHere } : {}),
        // asked and waiting on the person is neither: nothing is owed to the thread, and the master is not sent back to the person (ISS-1985)
        ...(asked ? { asked } : {}),
        ...(m.answeredBy ? { answeredBy: m.answeredBy } : {}),
        ...(m.claimedBy?.length ? { claimedBy: m.claimedBy } : {}),
        ...(!asked && !m.answeredBy && m.sinceMs >= STATUS_DUE_AFTER_MS
          ? { statusDue: true as const }
          : {}),
        ...(!asked && !m.answeredBy && m.sinceMs >= OVERDUE_AFTER_MS
          ? { overdue: true as const }
          : {}),
        ...(m.core ? { core: true as const } : {}),
      },
    });
  }
  for (const a of await openAsksOutsideOwed(
    projectId,
    owed.map((m) => m.id),
  )) {
    out.push({
      id: a.id,
      rid: a.rid,
      thread: a.thread,
      question: a.text,
      sinceMs: a.asked.sinceMs,
      heard: { author: a.to, messageId: a.asked.messageId, edit: false, asked: a.asked },
    });
  }
  return out;
}

export const casesOwedPorts: Pick<
  MastersPorts,
  | 'casesOwed'
  | 'roomAsksOwed'
  | 'ruleFindingsOwed'
  | 'staleWorkOwed'
  | 'parkAnswersOwed'
  | 'idleStretch'
  | 'unaskedWaitsOwed'
  | 'personQuestionsOwed'
> = {
  casesOwed: (projectId) => casesOwedMaster(projectId),
  roomAsksOwed: async (projectId) => [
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
    ...(await heardWithContext(projectId)),
  ],
  parkAnswersOwed: (projectId) => parksAnsweredByComment(projectId),
  idleStretch: (projectId) => idleStretchOf(projectId),
  staleWorkOwed: async (projectId) =>
    (await staleIssuesOf(projectId)).map((s) => ({
      issueId: s.issueId,
      key: s.key,
      status: s.status,
      hours: s.hours,
      lastActivityAt: s.lastActivityAt,
      holder: s.holder.label,
    })),
  personQuestionsOwed: (projectId) => questionsOwedToPerson(projectId),
  unaskedWaitsOwed: async (projectId) =>
    (await unaskedPersonWaitsOf(projectId)).map((u) => ({
      issueId: u.issueId,
      key: u.key,
      status: u.status,
      who: u.who,
      hours: u.hours,
      since: u.since,
      rule: u.rule,
    })),
  ruleFindingsOwed: async (projectId) =>
    ruleFindingsOwed(projectId, await readRuleLedgerCheck(projectId)),
};
