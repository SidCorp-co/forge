// The verdict shows a kept composition of the owed work (ISS-2207 c8), never waiting for the whole composer.

import { withReadMemo } from '../db/read-memo.js';
import { decisionWrittenBetween } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { type RunSlotsNow, runSlotsOf, slotsFull } from './admissible-line.js';
import type { OwedComposed } from './owed-compose.js';
import { BUILDER_RUN_ACT, composeOwed, type MasterRead, workOf } from './owed-compose.js';
import { mastersPorts } from './ports.js';

export const OWED_FRESH_MS = 30_000;
export const OWED_STALE_MS = 15 * 60_000;
export const OWED_BUDGET_MS = 3_000;

interface Kept {
  at: number;
  /** When its composing began: what it read is no newer than this. */
  from: number;
  composed: OwedComposed;
}

export interface OwedCacheDeps {
  compose: (deviceId: string, projectId: string) => Promise<OwedComposed>;
  now: () => number;
  budgetMs: number;
  openBuilderRuns: (projectId: string) => Promise<readonly string[]>;
  slots: (deviceId: string, projectId: string) => Promise<RunSlotsNow>;
  /** A decision written on an item of the project between the two times (ISS-2283 c113). */
  decidedBetween?: (projectId: string, since: Date, until: Date) => Promise<boolean>;
}

const kept = new Map<string, Kept>();
const composing = new Map<string, Promise<Kept | null>>();

const keyOf = (deviceId: string, projectId: string) => `${deviceId}:${projectId}`;

export function resetOwedCache(): void {
  kept.clear();
  composing.clear();
}

function refresh(deps: OwedCacheDeps, deviceId: string, projectId: string): Promise<Kept | null> {
  const key = keyOf(deviceId, projectId);
  const running = composing.get(key);
  if (running) return running;
  const from = deps.now();
  const run = deps
    .compose(deviceId, projectId)
    .then((composed): Kept => {
      const fresh = { at: deps.now(), from, composed };
      kept.set(key, fresh);
      return fresh;
    })
    .catch((err): null => {
      logger.warn(
        { err, projectId },
        'owed-cache: composing the owed work failed; the verdict reads it pending',
      );
      return null;
    })
    .finally(() => composing.delete(key));
  composing.set(key, run);
  return run;
}

export const PENDING_DIGEST = 'pending';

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
  const key = keyOf(deviceId, projectId);
  const held = kept.get(key);
  const age = held ? deps.now() - held.at : Number.POSITIVE_INFINITY;
  // a decision written over 30 s ago and after the keep may hold what it names: compose again (ISS-2283 c113)
  const decided =
    held && age > OWED_FRESH_MS && age <= OWED_STALE_MS
      ? await deps
          .decidedBetween?.(projectId, new Date(held.from), new Date(deps.now() - OWED_FRESH_MS))
          .catch((err) => {
            logger.warn(
              { err, projectId },
              'owed-cache: the decision read failed; composing again',
            );
            return true;
          })
      : false;
  if (held && age <= OWED_STALE_MS && !decided) {
    if (age > OWED_FRESH_MS) void refresh(deps, deviceId, projectId);
    const served = await asNow(deps, deviceId, projectId, held.composed);
    return workOf(served, projectId, lastDigest, whole);
  }
  const pending = refresh(deps, deviceId, projectId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.budgetMs);
  });
  const composed = await Promise.race([pending, budget]);
  clearTimeout(timer);
  return composed
    ? workOf(composed.composed, projectId, lastDigest, whole)
    : pendingWork(projectId);
}
