// The verdict (ISS-2207 c8) and the owed read (ISS-2304 r13) answer from a kept composition unless a counted write postdates it (ISS-2283 c113); once a reader asked, such a write starts composing it again (r14).

import { AsyncLocalStorage } from 'node:async_hooks';
import { liftPoolShare, type PoolShare, poolShare, withPoolShare } from '../db/pool-share.js';
import { newQueryTiming, withoutQueryTiming, withQueryTiming } from '../db/query-timing.js';
import { withReadMemo } from '../db/read-memo.js';
import { onTableWrite } from '../db/table-writes.js';
import { decisionWrittenBetween } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { type RunSlotsNow, runSlotsOf, slotsFull } from './admissible-line.js';
import type { OwedComposed } from './owed-compose.js';
import { BUILDER_RUN_ACT, composeOwed, type MasterRead, workOf } from './owed-compose.js';
import { OWED_WRITTEN_TABLES, owedWrittenBetween } from './owed-written.js';
import { mastersPorts } from './ports.js';
import { PENDING_DIGEST } from './verdict.js';

export const OWED_FRESH_MS = 30_000;
export const OWED_STALE_MS = 15 * 60_000;
export const OWED_BUDGET_MS = 3_000;
export const OWED_WRITE_SETTLE_MS = 1_000;
export const OWED_BEHIND_CONNECTIONS = 3;

interface Kept {
  at: number;
  from: number;
  composed: OwedComposed;
}

export interface OwedCacheDeps {
  compose: (deviceId: string, projectId: string) => Promise<OwedComposed>;
  now: () => number;
  budgetMs: number;
  openBuilderRuns: (projectId: string) => Promise<readonly string[]>;
  slots: (deviceId: string, projectId: string) => Promise<RunSlotsNow>;
  decidedBetween?: (projectId: string, since: Date, until: Date) => Promise<boolean>;
  writtenBetween?: (projectId: string, since: Date, until: Date) => Promise<boolean>;
  settleMs?: number;
}

type WrittenBetween = OwedCacheDeps['writtenBetween'];

const kept = new Map<string, Kept>();
const composing = new Map<string, Promise<Kept>>();

const keyOf = (deviceId: string, projectId: string) => `${deviceId}:${projectId}`;

export function resetOwedCache(): void {
  kept.clear();
  composing.clear();
  forgetOwedWrites();
}

function refresh(
  deps: OwedCacheDeps,
  deviceId: string,
  projectId: string,
  behind = false,
): Promise<Kept> {
  const key = keyOf(deviceId, projectId);
  const running = composing.get(key);
  if (running) {
    if (!behind) liftBehind(key);
    return running;
  }
  const from = deps.now();
  const compose = () => deps.compose(deviceId, projectId);
  const started = behind
    ? composeBehind(key, () => withoutQueryTiming(() => withQueryTiming(newQueryTiming(), compose)))
    : compose();
  const run = started.then((composed): Kept => {
    const fresh = { at: deps.now(), from, composed };
    kept.set(key, fresh);
    return fresh;
  });
  composing.set(key, run);
  run
    .catch((err: unknown) => {
      logger.warn({ err, projectId }, 'owed-cache: composing the owed work failed');
    })
    .finally(() => {
      if (composing.get(key) === run) composing.delete(key);
    });
  return run;
}

// one rule for both readers: no older than OWED_STALE_MS, no counted write since it began (up to lagMs ago), refreshed behind once past OWED_FRESH_MS
async function servable(
  deps: OwedCacheDeps,
  deviceId: string,
  projectId: string,
  written: WrittenBetween,
  lagMs: number,
): Promise<Kept | null> {
  watchWrites();
  readAt.set(keyOf(deviceId, projectId), deps.now());
  const held = kept.get(keyOf(deviceId, projectId));
  if (!held) return null;
  const now = deps.now();
  const age = now - held.at;
  if (age > OWED_STALE_MS) return null;
  if (await writtenSince(written, projectId, held.from, now - lagMs)) return null;
  if (age > OWED_FRESH_MS) void refresh(deps, deviceId, projectId, true).catch(() => {});
  return held;
}

async function writtenSince(
  written: WrittenBetween,
  projectId: string,
  since: number,
  until: number,
): Promise<boolean> {
  if (!written || until <= since) return false;
  return written(projectId, new Date(since), new Date(until)).catch((err: unknown) => {
    logger.warn({ err, projectId }, 'owed-cache: the write read failed; composing again');
    return true;
  });
}

export { PENDING_DIGEST };

export function pendingWork(projectId: string): MasterRead {
  const line = ` Core is still composing what this project owes you, so its count is not known yet: read it at \`forge-runner api projects/${projectId}/masters/owed\`.`;
  return {
    work: {
      admissible: 0,
      owed: 1,
      liveChecks: 0,
      digest: PENDING_DIGEST,
      nudge: `Pass.${line}`,
      owedLine: line,
      model: 'large',
      issueKey: null,
    },
    waits: [],
    added: null,
    lines: [],
    listed: new Set(),
    waiting: 0,
  };
}

const defaults: OwedCacheDeps = {
  compose: (deviceId, projectId) => withReadMemo(() => composeOwed(deviceId, projectId)),
  now: Date.now,
  budgetMs: OWED_BUDGET_MS,
  openBuilderRuns: (projectId) => mastersPorts().openBuilderRunIds(projectId),
  slots: runSlotsOf,
  decidedBetween: decisionWrittenBetween,
  writtenBetween: owedWrittenBetween,
};

// a kept composition never names a finished builder run or a gone slot holder (ISS-2284)
async function asNow(
  deps: OwedCacheDeps,
  deviceId: string,
  projectId: string,
  composed: OwedComposed,
): Promise<OwedComposed> {
  const runs = composed.owedNow.builderRuns ?? [];
  const [open, slots] = await Promise.all([
    runs.length > 0 ? deps.openBuilderRuns(projectId) : null,
    slotsFull(composed.slots) ? deps.slots(deviceId, projectId) : null,
  ]);
  if (!open && !slots) return composed;
  const still = new Set(open ?? []);
  const gone = new Set(open ? runs.filter((r) => !still.has(r.id)).map((r) => r.id) : []);
  return {
    ...composed,
    ...(slots ? { slots } : {}),
    owedNow: open
      ? { ...composed.owedNow, builderRuns: runs.filter((r) => !gone.has(r.id)) }
      : composed.owedNow,
    waits: composed.waits.filter((w) => !(w.act === BUILDER_RUN_ACT && gone.has(w.on))),
  };
}

export async function readMasterWorkForVerdict(
  deviceId: string,
  projectId: string,
  lastDigest: string | null,
  whole: boolean,
  deps: OwedCacheDeps = defaults,
): Promise<MasterRead> {
  const held = await servable(deps, deviceId, projectId, deps.decidedBetween, OWED_FRESH_MS);
  if (held) {
    const served = await asNow(deps, deviceId, projectId, held.composed);
    return workOf(served, projectId, lastDigest, whole);
  }
  const pending = refresh(deps, deviceId, projectId).catch((): null => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.budgetMs);
  });
  const composed = await Promise.race([pending, budget]);
  clearTimeout(timer);
  if (composed) return workOf(composed.composed, projectId, lastDigest, whole);
  // FB-1725: a keep past its window that no decision outdated is the last reading, and a count where pending has none
  const last = kept.get(keyOf(deviceId, projectId));
  if (
    last &&
    !(await writtenSince(deps.decidedBetween, projectId, last.from, deps.now() - OWED_FRESH_MS))
  ) {
    return workOf(
      await asNow(deps, deviceId, projectId, last.composed),
      projectId,
      lastDigest,
      whole,
    );
  }
  return pendingWork(projectId);
}

export interface OwedKeptRead {
  composed: OwedComposed;
  composedAt: Date;
}

export async function readOwedKept(
  deviceId: string,
  projectId: string,
  signal?: AbortSignal,
  deps: OwedCacheDeps = defaults,
): Promise<OwedKeptRead> {
  const held = await servable(deps, deviceId, projectId, deps.writtenBetween, 0);
  signal?.throwIfAborted();
  if (held) {
    const composed = await asNow(deps, deviceId, projectId, held.composed);
    return { composed, composedAt: new Date(held.from) };
  }
  const asked = deps.now();
  let got = await refresh(deps, deviceId, projectId);
  if (got.from < asked && (await writtenSince(deps.writtenBetween, projectId, got.from, asked)))
    got = await refresh(deps, deviceId, projectId);
  signal?.throwIfAborted();
  return { composed: got.composed, composedAt: new Date(got.from) };
}

const behindShares = new Map<string, PoolShare>();

// a composition nobody waits on holds at most OWED_BEHIND_CONNECTIONS of the pool, until a reader joins it
function composeBehind(key: string, compose: () => Promise<OwedComposed>): Promise<OwedComposed> {
  const share = poolShare(OWED_BEHIND_CONNECTIONS);
  behindShares.set(key, share);
  const run = withPoolShare(share, compose);
  void run.then(
    () => behindShares.get(key) === share && behindShares.delete(key),
    () => behindShares.get(key) === share && behindShares.delete(key),
  );
  return run;
}

function liftBehind(key: string): void {
  const share = behindShares.get(key);
  if (share) liftPoolShare(share);
}

const readAt = new Map<string, number>();
const writeComposed = new Map<string, Kept>();
let settling: ReturnType<typeof setTimeout> | undefined;
let watching = false;
// the writer's request, its read memo and its abort never reach the recompose a write starts
const outsideAnyRequest = AsyncLocalStorage.snapshot();

function forgetOwedWrites(): void {
  readAt.clear();
  writeComposed.clear();
  clearTimeout(settling);
  settling = undefined;
}

function watchWrites(): void {
  if (watching) return;
  watching = true;
  onTableWrite(OWED_WRITTEN_TABLES, () => owedWriteLanded());
}

export function owedWriteLanded(deps: OwedCacheDeps = defaults): void {
  if (settling) return;
  settling = outsideAnyRequest(() =>
    setTimeout(() => {
      settling = undefined;
      recomposeWritten(deps).catch((err: unknown) => {
        logger.warn({ err }, 'owed-cache: composing again behind a write failed');
      });
    }, deps.settleMs ?? OWED_WRITE_SETTLE_MS),
  );
  settling.unref?.();
}

async function recomposeWritten(deps: OwedCacheDeps): Promise<void> {
  const now = deps.now();
  for (const [key, held] of [...kept]) {
    if (now - (readAt.get(key) ?? Number.NEGATIVE_INFINITY) > OWED_STALE_MS) continue;
    const running = composing.get(key);
    if (running) {
      void running.then(
        () => owedWriteLanded(deps),
        () => owedWriteLanded(deps),
      );
      continue;
    }
    // composing for writes takes at most half the wall time of a project written to without pause
    if (writeComposed.get(key) === held && now < held.at + (held.at - held.from)) {
      owedWriteLanded(deps);
      continue;
    }
    const [deviceId = '', projectId = ''] = key.split(':');
    if (await writtenSince(deps.writtenBetween, projectId, held.from, now))
      refresh(deps, deviceId, projectId, true)
        .then((fresh) => writeComposed.set(key, fresh))
        .catch(() => {});
  }
}
