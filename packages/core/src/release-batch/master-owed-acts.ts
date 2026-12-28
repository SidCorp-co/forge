// The release acts a project's releases wait on its master for (ISS-1058, ISS-1278): each release's own
// standing (`release-view.ts:turnOf`) names who owes its act, and this reads those standings, never a
// second rule. Every wait naming the master is its owed work, whatever the act, so the master is
// placed and kept exactly while the release page says a release waits on it.

import type { Said } from '@forge/contracts/said';
import { owedActOfSaid } from '@forge/contracts/who-owes';
import { memoizedRead } from '../db/read-memo.js';
import { innermostAct, waitNamesMaster } from '../lib/master-wait.js';
import { releaseRunsByVersion } from '../pipeline/index.js';
import { readDraftHold } from './draft-hold.js';
import { waitingIssueIds } from './queries.js';
import { listReleasesInPlay } from './release-list-read.js';
import { readReleaseOwes } from './release-owes.js';
import { readReleaseStanding } from './release-standing.js';

const HELD_RULE = 'releases.rule.heldByDecision';

export interface ReleaseActOwed {
  version: string;
  /** The said key of the act the release's wait names, read through what wraps it: the act's identity. */
  key: string;
  /** The act as the release page says it to the master, in English. */
  act: string;
}

/**
 * Whether the project's master owes the release act a wait names, by the one rule read with the
 * project's policy and what the next release carries that cannot be undone, as the forecast reads it
 * (`forecast/release.ts:readReleaseFacts`); null where the wait names no release act. The steward
 * asks by this (`steward/ask-addressee.ts`, ISS-1058), so a routine cut or record is asked of the
 * master whoever the wait's words name.
 */
export async function masterTakesReleaseAct(projectId: string, act: Said): Promise<boolean | null> {
  const kind = owedActOfSaid(innermostAct(act).key);
  if (!kind?.startsWith('release.')) return null;
  const owes = await readReleaseOwes(projectId, await waitingIssueIds(projectId));
  return owes(kind).by === 'master';
}

/**
 * Every release whose standing waits on the project's master, with the act it names. Placement and
 * retirement count each as owed work (`masters/verdict.ts:workWaits`), so no act the release page
 * gives the master — opening a promotion change request (ISS-1278), answering a return, a gate's act
 * on its issues — reads `nothing_owed` beside it. Only releases still in play are weighed: one shipped,
 * failed or aborted waits on nobody (`release-view.ts:turnOf`), and weighing the hundreds a project
 * shipped was most of the owed read's time (ISS-2304).
 */
export async function releaseActsOwed(projectId: string): Promise<ReleaseActOwed[]> {
  const { releases } = await inPlay(projectId);
  return releases.flatMap((r) => {
    const w = r.waitingOn;
    // a wait the master recorded why it keeps, by a date to come or a condition, is not owed again (ISS-1318)
    if (!waitNamesMaster(w) || w.says.rule.key === HELD_RULE) return [];
    const act = w.says.rule.key === 'releases.rule.joinedSinceHold' ? `${w.act}; ${w.rule}` : w.act;
    return [{ version: r.version, key: innermostAct(w.says.act).key, act }];
  });
}

const inPlay = (projectId: string) =>
  memoizedRead(`releases-in-play:${projectId}`, () => listReleasesInPlay(projectId, null));

/** A release act the master's own hold keeps off its line while a condition stands. */
export interface ReleaseActHeld extends ReleaseActOwed {
  condition: string;
}

/** FB-1661: each release act held on a condition, so the master's read can lapse it on the event the condition names. */
export async function releaseActsHeld(projectId: string): Promise<ReleaseActHeld[]> {
  const { releases } = await inPlay(projectId);
  const held = releases.filter(
    (r) => waitNamesMaster(r.waitingOn) && r.waitingOn.says.rule.key === HELD_RULE,
  );
  const read = await Promise.all(
    held.map(async (r): Promise<ReleaseActHeld[]> => {
      const hold =
        r.state === 'draft'
          ? (await readDraftHold(projectId, []))?.hold
          : readReleaseStanding((await releaseRunsByVersion(projectId, r.version))[0]?.metadata)
              .hold;
      if (!hold?.condition || hold.until) return [];
      const key = innermostAct(r.waitingOn.says.act).key;
      return [{ version: r.version, key, act: r.waitingOn.act, condition: hold.condition }];
    }),
  );
  return read.flat();
}
