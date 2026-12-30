// What a kept owed composition reads as now, for the verdict (`owed-cache.ts`): a finished builder run or a
// gone slot holder is dropped (ISS-2284), and a room act older than the lag (an answer, a settle) reads the
// room parts again, so no brief hands a message settled since (ISS-2283 c107, FB-1627).

import { logger } from '../lib/logger.js';
import { slotsFull } from './admissible-line.js';
import type { Kept, OwedCacheDeps } from './owed-cache.js';
import { BUILDER_RUN_ACT, type OwedComposed } from './owed-compose.js';

// a kept composition never names a finished builder run or a gone slot holder (ISS-2284)
export async function asNow(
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

export async function roomsWrittenSince(
  deps: OwedCacheDeps,
  projectId: string,
  held: Kept,
  lagMs: number,
): Promise<boolean> {
  const since = held.roomsFrom ?? held.from;
  const until = deps.now() - lagMs;
  if (!deps.roomWrittenBetween || until <= since) return false;
  return deps.roomWrittenBetween(projectId, new Date(since), new Date(until));
}

/** The room parts read again within the budget: null where no room act came, 'unread' where they could not be read in time. */
export async function roomsAsNow(
  deps: OwedCacheDeps,
  ids: { deviceId: string; projectId: string; key: string },
  held: Kept,
  kept: Map<string, Kept>,
  lagMs: number,
): Promise<OwedComposed | 'unread' | null> {
  const { deviceId, projectId } = ids;
  const written = await roomsWrittenSince(deps, projectId, held, lagMs).catch((err: unknown) => {
    logger.warn({ err, projectId }, 'owed-cache: the room write read failed; composing again');
    return true;
  });
  if (!written) return null;
  if (!deps.recomposeRooms) return 'unread';
  const asked = deps.now();
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.budgetMs);
  });
  const rooms = await Promise.race([
    deps.recomposeRooms(deviceId, projectId, held.composed, abort.signal).catch(() => null),
    budget,
  ]);
  clearTimeout(timer);
  if (!rooms) {
    abort.abort();
    return 'unread';
  }
  if (kept.get(ids.key) === held) kept.set(ids.key, { ...held, roomsFrom: asked, composed: rooms });
  return rooms;
}
