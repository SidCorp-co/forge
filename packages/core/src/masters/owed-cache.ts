/**
 * What the box's verdict is shown of the work a master owes, never waiting for the whole composer
 * (ISS-2207 c8). The runner gives the verdict call 15 seconds and a project with hundreds of owed
 * items composes for longer than that, so every sweep timed out and no master was placed. The slow
 * half (`owed-compose.ts:composeOwed`) is kept per box and project: a fresh keep answers at once, an
 * older one answers at once while one background composition replaces it, and with nothing kept the
 * verdict waits a short budget and then answers a line that names where the whole of it is read.
 */

import { withReadMemo } from '../db/read-memo.js';
import type { OwedComposed } from './owed-compose.js';
import { composeOwed, type MasterRead, workOf } from './owed-compose.js';

/** A keep this young answers without a new composition. */
export const OWED_FRESH_MS = 30_000;
/** A keep this old is no longer shown as the work: the verdict waits the budget for a new one. */
export const OWED_STALE_MS = 15 * 60_000;
/** How long a verdict with nothing kept waits for the composition before it answers the pending line. */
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
    // a composition that failed keeps the earlier answer and is tried again by the next verdict
    .catch((): null => null)
    .finally(() => composing.delete(key));
  composing.set(key, run);
  return run;
}

export const PENDING_DIGEST = 'pending';

/** The count-only answer: it asks a pass, and the line names the door that reads the composed work. */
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
  };
}

const defaults: OwedCacheDeps = {
  // its own reading: the background composition must not share the memo of the request that started it
  compose: (deviceId, projectId) => withReadMemo(() => composeOwed(deviceId, projectId)),
  now: Date.now,
  budgetMs: OWED_BUDGET_MS,
};

/** The work for a verdict: kept where it is, composed within the budget where it is not, pending after it. */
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
