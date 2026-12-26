// The verdict shows a kept composition of the owed work (ISS-2207 c8), never waiting for the whole composer.

import { withReadMemo } from '../db/read-memo.js';
import { logger } from '../lib/logger.js';
import type { OwedComposed } from './owed-compose.js';
import { composeOwed, type MasterRead, workOf } from './owed-compose.js';

export const OWED_FRESH_MS = 30_000;
export const OWED_STALE_MS = 15 * 60_000;
export const OWED_BUDGET_MS = 3_000;

interface Kept {
  at: number;
  composed: OwedComposed;
}

export interface OwedCacheDeps {
  compose: (deviceId: string, projectId: string) => Promise<OwedComposed>;
  now: () => number;
  budgetMs: number;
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
  const run = deps
    .compose(deviceId, projectId)
    .then((composed): Kept => {
      const fresh = { at: deps.now(), composed };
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
};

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
  if (held && age <= OWED_STALE_MS) {
    if (age > OWED_FRESH_MS) void refresh(deps, deviceId, projectId);
    return workOf(held.composed, projectId, lastDigest, whole);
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
