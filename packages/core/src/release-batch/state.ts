import type { ReleaseAbortView } from '@forge/contracts/releases';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import type { ReleaseAttemptRow } from '../db/schema-release-ledger.js';
import { peopleOf } from '../lib/people.js';
import { type RunFailure, readRunFailure } from '../pipeline/index.js';
import { abortActorOf, abortViewOf } from './abort-account.js';
import { type ReleaseChannel, resolveReleaseChannels } from './channel.js';
import { type ReleaseFinishRecord, readFinishRecord } from './finish-job.js';
import { type ReleaseMethod, readMethod } from './method.js';
import { RECORDED_VERIFICATIONS, type RecordedVerification } from './plan.js';
import { loadReleaseRoster, type ReleaseRoster } from './queries.js';
import { residueOf } from './residue.js';
import { type LiveState, readLiveState, type VerifyConfig } from './verify.js';
import { readLineageRun } from './version-store.js';
import { attemptsOf } from './versions.js';
import { type ReleaseJob, releaseJobAct, releaseJobsOf } from './release-job.js';
import { sayEn } from '@forge/contracts/said';

interface ReleaseRunState {
  runId: string;
  projectId: string;
  runStatus: string;
  /** Why a run that ended `failed` failed, as its close recorded it; null on every other run (ISS-928). */
  failure: RunFailure | null;
  /**
   * How it was aborted, as its abort recorded it: the reason, who, the blocker, whether it pushed,
   * where the roster went and what carries its version. `recorded: false` on a run cancelled with
   * no abort on record; null where no abort began and nobody cancelled it (ISS-1095).
   */
  abort: ReleaseAbortView | null;
  /** The roster issues a release that shipped could not close, waiting to close into it (ISS-928). */
  residue: string[];
  /** The version this release cut. `null` only on a release row nothing versioned. */
  version: string | null;
  roster: ReleaseRoster;
  /** Where the run's release job stands, apart from the production acts in `attempts` (FB-1621). */
  releaseJob: ReleaseJob & { says: string };
  /** What `attempts` holds, so an empty one is never read as "no job". */
  attemptsList: typeof ATTEMPTS_LIST;
  /** The production acts the ledger recorded for this run (`deploy`, `verify`); none for a deploy still waiting on a person's confirm. */
  attempts: ReleaseAttemptRow[];
  /** Read at request time from the probes the close reads; `null` where there are none to read. */
  live: LiveState | null;
  /**
   * How the close is proved, as the run recorded it: at the open, then again by the close itself,
   * so an open run's value is its opening forecast. `null` on a run that recorded none.
   */
  verification: RecordedVerification | null;
  /** `null` when the run never announced one. */
  method: ReleaseMethod | null;
  /** True when the agent announced that it could not load its method. */
  methodUnloaded: boolean;
  /** The last finish attempt, `null` before the first `finish` call. */
  finish: ReleaseFinishRecord | null;
}

const ATTEMPTS_LIST = 'deploy and verify acts only; the release job is `releaseJob`';

/** The probes production declares, read for this state's live line only: no close reads them. */
function liveProbes(channels: ReleaseChannel[]): VerifyConfig | null {
  return channels.find((c) => c.verify !== null)?.verify ?? null;
}

/** The run's own record of how its close is proved, stamped at create and again at the close. */
function recordedVerification(
  meta: Record<string, unknown>,
  runId: string,
): RecordedVerification | null {
  const value = meta.verification;
  if (value === undefined || value === null) return null;
  if ((RECORDED_VERIFICATIONS as readonly unknown[]).includes(value)) {
    return value as RecordedVerification;
  }
  throw new Error(
    `release run ${runId} records verification ${JSON.stringify(value)}, which is none of ${RECORDED_VERIFICATIONS.join(', ')}`,
  );
}

async function readRun(runId: string) {
  const [run] = await db
    .select({
      projectId: pipelineRuns.projectId,
      status: pipelineRuns.status,
      metadata: pipelineRuns.metadata,
      releaseVersion: pipelineRuns.releaseVersion,
    })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  return run;
}

/** The run's abort as its release's attempts read it (`abort-account.ts`), its actor named. */
async function abortOf(runId: string): Promise<ReleaseAbortView | null> {
  const run = await readLineageRun(db, runId);
  if (!run) return null;
  const actor = abortActorOf(run.metadata);
  const named = await peopleOf([actor]);
  const people = new Map([...named].map(([id, person]) => [id, { id, ...person }]));
  return abortViewOf(run, people);
}

/**
 * The whole of one release run, or `null` when the run is not one. The run row is read again
 * once the probes answer, so a probe that holds the call for its whole cap cannot hand back a
 * finish record or a run status from before it.
 */
export async function readReleaseRunState(runId: string): Promise<ReleaseRunState | null> {
  const first = await readRun(runId);
  if (!first) return null;
  if ((first.metadata as { source?: unknown } | null)?.source !== 'release-batch') return null;

  const channels = await resolveReleaseChannels(first.projectId);
  const verify = liveProbes(channels);
  const [roster, attempts, live, jobsBy] = await Promise.all([
    loadReleaseRoster(first.projectId),
    attemptsOf([runId]),
    verify ? readLiveState(verify) : Promise.resolve(null),
    releaseJobsOf([runId]),
  ]);
  const releaseJob = jobsBy.get(runId) ?? { state: 'none' as const };
  const run = (await readRun(runId)) ?? first;
  const meta = (run.metadata ?? {}) as Record<string, unknown>;
  const method = readMethod(meta);
  const abort = await abortOf(runId);

  return {
    runId,
    projectId: run.projectId,
    runStatus: run.status,
    failure: readRunFailure(meta),
    abort,
    residue: residueOf(meta),
    version: run.releaseVersion,
    roster,
    releaseJob: { ...releaseJob, says: sayEn(releaseJobAct(releaseJob)) },
    attemptsList: ATTEMPTS_LIST,
    attempts,
    live,
    verification: recordedVerification(meta, runId),
    method,
    methodUnloaded: method !== null && !method.loaded,
    finish: readFinishRecord(meta),
  };
}
