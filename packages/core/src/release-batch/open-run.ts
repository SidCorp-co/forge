// The release row, its version and its name opened in one transaction, then its roster claimed
// (split from `create.ts`).

import type { ReleaseNaming } from '@forge/contracts/release-notes';
import type { ReleaseBump, ReleaseCutAs } from '@forge/contracts/releases';
import { db } from '../db/client.js';
import { setWorkStep } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { emitEvent } from '../outbox/index.js';
import type { OneShotRunSpec } from '../pipeline/index.js';
import { insertOneShotRun } from '../pipeline/index.js';
import { claimRoster } from './claim-conflicts.js';
import { carryNaming } from './naming.js';
import { sameCutUnderLock } from './same-cut.js';
import { cutReleaseVersionChosen } from './version-store.js';

async function markReleaseSteps(issueIds: string[], runId: string): Promise<void> {
  for (const id of issueIds) {
    try {
      await setWorkStep(db, id, 'release');
    } catch (err) {
      logger.warn({ err, issueId: id, runId }, 'release-batch: could not mark the release step');
    }
  }
}

/**
 * The release row, its version and its name in ONE transaction, then the roster claimed onto it. Cutting the
 * number after the row committed would leave a window in which a release row has no identity; a
 * roster another caller claimed first cancels the row and refuses by name.
 */
export async function openClaimedRun(args: {
  projectId: string;
  issueIds: string[];
  metadata: Record<string, unknown>;
  naming: ReleaseNaming | null;
  userId: string;
  /** How it is cut, recorded on the run as the cut's own fact (`metadata.cutAs`); absent, `person`. */
  cutAs?: ReleaseCutAs | undefined;
  /** The version the agent named, in the stored shape; null lets the rule decide. */
  version: string | null;
  bump?: ReleaseBump | undefined;
}) {
  const opened = await openRunOrSame(args, false);
  if ('same' in opened) throw new Error('openClaimedRun: a same-cut answer was not asked for');
  return opened;
}

export async function openRunOrSame(args: Parameters<typeof openClaimedRun>[0], sameCut: boolean) {
  const { projectId, issueIds } = args;
  const metadata = { ...args.metadata, cutAs: args.cutAs ?? 'person' };
  const runSpec: OneShotRunSpec = { projectId, kind: 'system', metadata };
  const opened = await db.transaction(async (tx) => {
    const same = sameCut ? await sameCutUnderLock(tx, projectId, issueIds) : null;
    if (same) return { same };
    const row = await insertOneShotRun(tx, runSpec);
    const { version: cut, chose } = await cutReleaseVersionChosen(tx, {
      runId: row.id,
      projectId,
      issueIds,
      given: args.version,
      bump: args.bump ?? null,
    });
    await carryNaming(tx, {
      projectId,
      version: cut,
      runId: row.id,
      given: args.naming,
      by: args.userId,
      roster: issueIds,
    });
    // every cut is named (REQ-40 BC-14): one nobody named is drafted off this event, never left bare
    await emitEvent(tx, 'release.cut', { projectId, runId: row.id, version: cut });
    return { run: row, version: cut, chose };
  });
  if ('same' in opened) return opened;
  const { run, version, chose } = opened;
  const claimed = await claimRoster(projectId, issueIds, run.id, args.userId);
  // a closed issue the release carries has no work left to step through: its status stays `closed`
  const stepping = claimed.filter((r) => r.status !== 'closed').map((r) => r.id);
  await markReleaseSteps(stepping, run.id);
  return { run, version, chose };
}
