// The finish record a release run carries (`pipeline_runs.metadata.finish`): its
// shape, how it is read off the run, and the compare-and-set that writes it.

import { and, sql } from 'drizzle-orm';
import { pipelineRuns } from '../db/schema.js';
import type { TransitionActor } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { writeRunMetadata } from '../pipeline/index.js';
import { RUN_NOT_ABORTED } from './abort-stamp.js';
import { RECORDED_VERIFICATIONS, type RecordedVerification } from './plan.js';
import type { NotJudged } from './record-not-judged.js';
import { recordedSitesOf, type SiteRecord } from './release-sites.js';

type FinishState = 'accepted' | 'verifying' | 'closing' | 'finished' | 'failed';

export const IN_FLIGHT: ReadonlySet<FinishState> = new Set(['accepted', 'verifying', 'closing']);
const STATES: ReadonlySet<string> = new Set([...IN_FLIGHT, 'finished', 'failed']);

/** Where a finished release's `commit` came from (ISS-1079), or, with `from: null`, why it names none. */
export interface ShippedCommitSource {
  /** `finish`: the finish's caller named it; `deploy`: the deploy this run dispatched reported it;
   *  `attached`: a caller attached it afterwards (`shipped-commit.ts:attachShippedCommit`). */
  from: 'finish' | 'deploy' | 'attached' | null;
  said: string;
  /** The commit the finish named, kept where the release shipped a descendant of it instead: the one
   *  its deploy was seen serving, or the one the door corrected it to (ISS-1079 r2). */
  named?: string | null;
  /** A commit the deploy was seen serving that was not taken as shipped, since it was not read to
   *  descend from the commit the finish named, and why; the named commit stands meanwhile. */
  served?: { commit: string; why: string } | null;
}

/** Why an attempt ended red, in the vocabulary the door answers with. */
export interface FinishRefusal {
  code: string;
  reason: string;
  live: string | null;
}

export interface ReleaseFinishRecord {
  /** One per accepted attempt. A retry of the same attempt answers the same id. */
  requestId: string;
  state: FinishState;
  /** The whole sha the caller claims was pushed, or `null` to ask only that the deploy arrived. Once
   *  `finished`, the commit the release shipped, wherever `shipped` says it came from. */
  commit: string | null;
  /** Where a finished release's `commit` came from, or why it names none; `null` before it finished. */
  shipped?: ShippedCommitSource | null;
  requestedBy: TransitionActor;
  acceptedAt: string;
  updatedAt: string;
  /** Bumped by every write; the compare-and-set token. */
  version: number;
  /** The worker holding this attempt, while one does. */
  owner: string | null;
  leaseUntil: string | null;
  workerStarts: number;
  closed: string[] | null;
  failed: Array<{ id: string; reason: string }> | null;
  refusal: FinishRefusal | null;
  /** How the close was proved; `recorded` where it is the agent's record. `null` before
   *  that is known, and on older records, whose `closing` was only ever reached by a green probe. */
  verification: RecordedVerification | null;
  finishedAt: string | null;
  /** Each production site this finish records shipped, with what it serves (ISS-1077); absent on a
   *  record written before sites were recorded. */
  sites?: SiteRecord[] | null;
  /** Each closed issue with a criterion no judge passed (`record-not-judged.ts`); absent where none. */
  notJudged?: NotJudged[];
}

const VERIFICATIONS: ReadonlySet<string> = new Set<string>(RECORDED_VERIFICATIONS);

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function actorOf(v: unknown): TransitionActor | null {
  if (typeof v !== 'object' || v === null) return null;
  const a = v as Record<string, unknown>;
  const id = str(a.id);
  if (!id) return null;
  if (a.type === 'user') {
    return a.agency === 'human' || a.agency === 'agent'
      ? { type: 'user', id, agency: a.agency }
      : null;
  }
  const ownerId = str(a.ownerId);
  if (a.type === 'device' && ownerId) return { type: 'device', id, ownerId };
  return null;
}

/**
 * The finish record a run carries, or `null` when it carries none. A record this
 * code cannot read is `null` too, and logged: it is never guessed into a state.
 */
export function readFinishRecord(metadata: unknown): ReleaseFinishRecord | null {
  const raw = (metadata as { finish?: unknown } | null)?.finish;
  if (raw === undefined || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const requestId = str(r.requestId);
  const state = str(r.state);
  const requestedBy = actorOf(r.requestedBy);
  if (!requestId || !state || !STATES.has(state) || !requestedBy || typeof r.version !== 'number') {
    logger.error({ finish: raw }, 'release-batch: a finish record this code cannot read');
    return null;
  }
  const refusal = r.refusal as Record<string, unknown> | null | undefined;
  return {
    requestId,
    state: state as FinishState,
    commit: str(r.commit),
    requestedBy,
    acceptedAt: str(r.acceptedAt) ?? '',
    updatedAt: str(r.updatedAt) ?? '',
    version: r.version,
    owner: str(r.owner),
    leaseUntil: str(r.leaseUntil),
    workerStarts: typeof r.workerStarts === 'number' ? r.workerStarts : 0,
    closed: Array.isArray(r.closed) ? (r.closed as string[]) : null,
    failed: Array.isArray(r.failed) ? (r.failed as Array<{ id: string; reason: string }>) : null,
    refusal:
      refusal && typeof refusal === 'object'
        ? {
            code: str(refusal.code) ?? 'RELEASE_FINISH_ERRORED',
            reason: str(refusal.reason) ?? '',
            live: str(refusal.live),
          }
        : null,
    verification: VERIFICATIONS.has(str(r.verification) ?? '')
      ? (r.verification as RecordedVerification)
      : null,
    finishedAt: str(r.finishedAt),
    shipped: shippedOf(r.shipped),
    sites: recordedSitesOf({ finish: r }),
    ...(Array.isArray(r.notJudged) && r.notJudged.length > 0
      ? { notJudged: r.notJudged as NotJudged[] }
      : {}),
  };
}

const SHIPPED_FROM: ReadonlySet<string> = new Set(['finish', 'deploy', 'attached']);

function shippedOf(v: unknown): ShippedCommitSource | null {
  if (typeof v !== 'object' || v === null) return null;
  const s = v as Record<string, unknown>;
  const said = str(s.said);
  if (!said) return null;
  const from = str(s.from);
  const named = str(s.named);
  const served = s.served as { commit?: unknown; why?: unknown } | null | undefined;
  const servedCommit = str(served?.commit);
  const servedWhy = str(served?.why);
  return {
    from: from && SHIPPED_FROM.has(from) ? (from as ShippedCommitSource['from']) : null,
    said,
    ...(named ? { named } : {}),
    ...(servedCommit && servedWhy ? { served: { commit: servedCommit, why: servedWhy } } : {}),
  };
}

/**
 * Where a finished record's commit came from: its `shipped.from`, or `finish` for a commit a record
 * written before ISS-1079 holds, since the finish was then its only writer. Null where it holds none.
 */
export function heldCommitFrom(record: ReleaseFinishRecord): ShippedCommitSource['from'] {
  if (!record.commit) return null;
  return record.shipped?.from ?? 'finish';
}

export function isInFlight(record: ReleaseFinishRecord | null): boolean {
  return record !== null && IN_FLIGHT.has(record.state);
}

/**
 * Write `next` over the record whose version was `expected` (`null` = the run
 * carries no record). `false` when somebody else wrote in between, or, with
 * `runOpen`, when the run was aborted in between: cancelled, or stamped by an abort under way.
 */
export async function compareAndSet(
  runId: string,
  expected: number | null,
  next: ReleaseFinishRecord,
  { runOpen = false }: { runOpen?: boolean } = {},
): Promise<boolean> {
  const version =
    expected === null
      ? sql`${pipelineRuns.metadata} -> 'finish' IS NULL`
      : sql`(${pipelineRuns.metadata} -> 'finish' ->> 'version')::int = ${expected}`;
  const guard = runOpen ? and(version, RUN_NOT_ABORTED) : version;
  return writeRunMetadata(runId, {
    merge: { finish: next },
    when: guard,
    touch: false,
  });
}

export function stamp(
  prev: ReleaseFinishRecord,
  patch: Partial<ReleaseFinishRecord>,
): ReleaseFinishRecord {
  return { ...prev, ...patch, version: prev.version + 1, updatedAt: new Date().toISOString() };
}
