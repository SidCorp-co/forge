// A finish sent to a run that already ended (ISS-1352): it records what the stored record lacks, or is
// refused `RELEASE_FINISH_STANDS` naming the finish that stands. It never answers success while
// dropping what it was sent.

import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { releaseAttempts } from '../db/schema-release-ledger.js';
import type { TransitionActor } from '../issues/index.js';
import type { readReleaseRun } from './finish.js';
import { type ReleaseFinishRecord, readFinishRecord } from './finish-record.js';
import { refuseRelease } from './refuse.js';
import type { SiteRecord } from './release-sites.js';
import { runAccountOf } from './run-account.js';
import { attachShippedCommit } from './shipped-commit.js';

interface SentFinish {
  commit: string | null;
  note?: string | undefined;
  sites?: SiteRecord[] | undefined;
}

type EndedRun = NonNullable<Awaited<ReturnType<typeof readReleaseRun>>>;

/** The account the run already holds: its finish's note, else what a record door took. */
async function heldAccountOf(runId: string, run: EndedRun): Promise<string | null> {
  const noted = runAccountOf(run.metadata);
  if (noted) return noted;
  const attempts = await db
    .select({ account: releaseAttempts.account })
    .from(releaseAttempts)
    .where(eq(releaseAttempts.runId, runId));
  return attempts.find((a) => a.account)?.account ?? null;
}

/** A short sha and the whole sha it abbreviates are one commit. */
const sameCommit = (held: string, sent: string) =>
  held === sent || (sent.length >= 7 && held.startsWith(sent));

const siteKey = (sites: readonly SiteRecord[]) =>
  sites
    .map((s) => `${s.name}=${s.serves}`)
    .sort()
    .join(', ');

function standing(record: ReleaseFinishRecord, account: string | null): string {
  return `The finish that stands is request ${record.requestId}, finished ${record.finishedAt ?? record.updatedAt}, with commit ${record.commit ?? 'none'} and ${account ? 'an account' : 'no account'}.`;
}

function refuse(runId: string, detail: string): never {
  throw refuseRelease(
    'RELEASE_FINISH_STANDS',
    `Release run ${runId} already ended, and nothing of this finish was recorded. ${detail}`,
  );
}

/**
 * Refuses a finish an ended run cannot take, and attaches the commit its finished record lacks,
 * answering true where it did, so the caller reads the record again. The caller writes the account,
 * so a refusal records nothing.
 */
export async function assertEndedRunTakes(
  runId: string,
  run: EndedRun,
  sent: SentFinish,
  actor: TransitionActor,
): Promise<boolean> {
  const record = readFinishRecord(run.metadata);
  const finished = record?.state === 'finished';
  if (!finished && run.status === 'failed') {
    const failure = (run.metadata as { failure?: { code?: string; detail?: string } }).failure;
    refuse(
      runId,
      `It ended \`failed\` (${failure?.code ?? 'no code recorded'}: ${failure?.detail ?? 'no detail recorded'}) with no finish, and a failed run takes none. Read it with GET /api/projects/${run.projectId}/release-batches/${runId}/state; where its code is deployed, write the release record with POST /api/projects/${run.projectId}/release-records.`,
    );
  }
  if (!finished && run.status !== 'completed') return false;

  const account = sent.note ? await heldAccountOf(runId, run) : null;
  const names = record && finished ? standing(record, account) : 'It ended `completed`.';
  if (sent.note && account && account !== sent.note) {
    refuse(runId, `It already holds a different account, which is not replaced. ${names}`);
  }
  if (!record || !finished) return false;

  const held = record.commit?.toLowerCase() ?? null;
  const named = record.shipped?.named?.toLowerCase() ?? null;
  if (sent.commit && held && !sameCommit(held, sent.commit)) {
    if (!named || !sameCommit(named, sent.commit)) {
      refuse(
        runId,
        `It records a different commit than ${sent.commit}; POST /api/projects/${run.projectId}/release-batches/${runId}/shipped-commit corrects a finish-named commit to a descendant production serves. ${names}`,
      );
    }
  }
  if (sent.sites && siteKey(sent.sites) !== siteKey(record.sites ?? [])) {
    refuse(
      runId,
      `It records the sites ${siteKey(record.sites ?? []) || 'none'}, not ${siteKey(sent.sites)}. ${names}`,
    );
  }
  if (sent.commit && !held) {
    await attachShippedCommit({
      projectId: run.projectId,
      runId,
      commit: sent.commit,
      userId: actor.type === 'user' ? actor.id : actor.ownerId,
      evidence: 'named by a finish sent after the release finished',
    });
    return true;
  }
  return false;
}
