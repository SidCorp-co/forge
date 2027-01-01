// What a person waits on a master for, read for its pass (`masters/owed.ts`): a case waiting on it
// (ISS-1536 phase 3), and the rule findings the daily run owes it. Composed here, the one place `masters`
// is given what `support`, `cases` and `knowledge` hold; split out of `execution-ports.ts` to hold its length.

import { casesOwedMaster } from './cases/index.js';
import { heardWithContext } from './execution-ports-heard.js';
import { heldHostEventsOf } from './execution-ports-held-host.js';
import { idleStretchOf } from './idle-master-sweep.js';
import { parksAnsweredByComment, staleIssuesOf, unaskedPersonWaitsOf } from './issues/index.js';
import { readRuleLedgerCheck } from './knowledge/index.js';
import {
  heldEventsOf,
  type MastersPorts,
  promiseWaitDue,
  promiseWaitsRead,
  type RoomAskOwed,
} from './masters/index.js';
import { readGateProfile } from './project-config/index.js';
import { questionsOwedToPerson } from './questions/index.js';
import { releasesNamed } from './release-batch/index.js';
import { slotShortfallOf } from './slot-refill-sweep.js';
import {
  casesUntold,
  masterProductDebtOwed,
  ownerWaitsPastADay,
  projectRequestSlips,
  roomPromisesOwed,
  ruleFindingsOwed,
} from './support/index.js';

const eventsOf: NonNullable<MastersPorts['eventsNamed']> = async (projectId, named, now) =>
  (
    await Promise.all([
      heldEventsOf(projectId, named, now),
      heldHostEventsOf(projectId, named, now),
    ])
  ).flat();

async function roomPromisesDue(projectId: string, now = new Date()): Promise<RoomAskOwed[]> {
  const promises = await roomPromisesOwed(projectId, now);
  const { versions, events } = promiseWaitsRead(promises.flatMap((p) => p.waitsOn ?? []));
  const [releases, happened] = await Promise.all([
    versions.length > 0 ? releasesNamed(projectId, versions) : [],
    events ? eventsOf(projectId, events, now) : [],
  ]);
  return promises.flatMap((p) => {
    const waited = p.waitsOn
      ? promiseWaitDue(p.waitsOn, p.sinceMs > 0, releases, happened)
      : { due: true, said: null };
    const seen =
      !waited.due && p.deferred && p.sinceMs > 0
        ? { due: true, said: `its later time came; it still waits on ${p.waitsOn}` }
        : waited;
    if (!seen.due) return [];
    const question = seen.said ? `${p.what}; ${seen.said}` : p.what;
    return [
      {
        id: p.id,
        rid: p.rid,
        thread: p.thread,
        question,
        sinceMs: p.sinceMs,
        promise: true as const,
      },
    ];
  });
}

export const casesOwedPorts: Pick<
  MastersPorts,
  | 'casesOwed'
  | 'casesUntoldOwed'
  | 'roomAsksOwed'
  | 'requestSlipsOwed'
  | 'productDebtOwed'
  | 'ownerWaitsOwed'
  | 'ruleFindingsOwed'
  | 'staleWorkOwed'
  | 'parkAnswersOwed'
  | 'idleStretch'
  | 'slotShortfallOwed'
  | 'unaskedWaitsOwed'
  | 'personQuestionsOwed'
  | 'eventsNamed'
> = {
  eventsNamed: eventsOf,
  casesOwed: (projectId) => casesOwedMaster(projectId),
  casesUntoldOwed: (projectId) => casesUntold(projectId),
  roomAsksOwed: async (projectId, signal) => {
    const [promised, heard] = await Promise.all([
      // a promise the master made in a room thread, due and not yet kept by a delivered post (ISS-1885)
      roomPromisesDue(projectId),
      // a message in a room this master voices, which core woke it for (ISS-1885)
      heardWithContext(projectId, signal),
    ]);
    return [...promised, ...heard];
  },
  requestSlipsOwed: async (projectId) =>
    (await projectRequestSlips(projectId)).map((r) => ({
      id: r.id,
      rid: r.rid,
      thread: r.thread,
      at: r.createdAt.toISOString(),
      messageId: r.messageId,
      author: r.author,
      text: r.text,
      slips: r.slips,
    })),
  ownerWaitsOwed: (projectId, keep) => ownerWaitsPastADay(projectId, new Date(), keep),
  productDebtOwed: (projectId) => masterProductDebtOwed(projectId),
  parkAnswersOwed: (projectId) => parksAnsweredByComment(projectId),
  idleStretch: (projectId) => idleStretchOf(projectId),
  slotShortfallOwed: (deviceId, projectId, queued) => slotShortfallOf(deviceId, projectId, queued),
  staleWorkOwed: async (projectId) =>
    (await staleIssuesOf(projectId)).map((s) => ({
      issueId: s.issueId,
      key: s.key,
      status: s.status,
      hours: s.hours,
      lastActivityAt: s.lastActivityAt,
      holder: s.holder.label,
      heldUntil: s.heldUntil,
      parkUnasked: s.parkUnasked,
    })),
  personQuestionsOwed: (projectId) => questionsOwedToPerson(projectId),
  unaskedWaitsOwed: async (projectId) => {
    const waits = await unaskedPersonWaitsOf(projectId);
    const profile = waits.length > 0 ? await readGateProfile(projectId) : undefined;
    return waits.map((u) => ({
      profile,
      issueId: u.issueId,
      key: u.key,
      status: u.status,
      who: u.who,
      hours: u.hours,
      since: u.since,
      rule: u.rule,
    }));
  },
  ruleFindingsOwed: async (projectId) =>
    ruleFindingsOwed(projectId, await readRuleLedgerCheck(projectId)),
};
