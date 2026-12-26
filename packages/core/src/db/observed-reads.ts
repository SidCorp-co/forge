// What a platform answers, as a person's reads of what waits on them may show it: the last reading
// observed, with the time it was read, not a fresh call to the platform on every read (ISS-1070 r13,
// r14): forge-dev's attention read asked each production binding's Coolify deployment list, runtime
// probe and storefront Autoflow drafts on every request, ~850 ms each. A read changes nothing it
// reads, so it may be shown what was observed a moment ago, saying when (VISION: state-never-lies):
// - younger than {@link FRESH_MS}: served as it was read;
// - younger than {@link TRUST_MS}: served as it was read, while a reading in the background replaces it;
// - older, never read, or not covering what is asked: the read waits for a shared fresh reading.
// A page read (ISS-2304 r6) never waits: the latest observed at any age, or what stands for none yet.
// Outside both (a release, the sweep, a gate) every reading is fresh, and recorded here.

import { AsyncLocalStorage } from 'node:async_hooks';
import { background } from '../lib/background.js';
import { logger } from '../lib/logger.js';
import { carryToQuietPoints } from './query-timing.js';
import { inReadMemo, withoutReadMemo } from './read-memo.js';

export interface ObservedAt {
  what: string;
  observedAt: string | null;
}

type Scope = { kind: 'person' } | { kind: 'page'; shown: Map<string, ObservedAt> };

const observed = new AsyncLocalStorage<Scope>();
// a batch a person's read waits on runs as that read, wherever the answer that fired it came from
carryToQuietPoints(observed as AsyncLocalStorage<unknown>);

/**
 * Runs `fn` as a person's read of what waits on them (Needs you, attention, home): a reading of a
 * platform inside it may be one observed a moment ago and said so ({@link observedReading}), where
 * every other read reads it afresh.
 */
export function withObservedReads<T>(fn: () => T): T {
  return observed.run({ kind: 'person' }, fn);
}

/** Runs `fn` as a page read, answering beside its value each reading it was shown and when observed. */
export async function withPageReads<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; observed: ObservedAt[] }> {
  const shown = new Map<string, ObservedAt>();
  const value = await observed.run({ kind: 'page', shown }, fn);
  return { value, observed: [...shown.values()] };
}

/** Whether this code runs inside {@link withObservedReads} or {@link withPageReads}. */
export const observedReadsAllowed = (): boolean => observed.getStore() !== undefined;

/** How long a reading is served as it was read, with no reading started. */
export const FRESH_MS = 30_000;

/** How long a reading may be served at all: one older is never shown, a fresh one is read first. */
export const TRUST_MS = 5 * 60_000;

interface Held {
  reading: unknown;
  /** When the read that answered it started: its age is never less than what it says. */
  at: number;
}

const held = new Map<string, Held>();
const reading = new Map<string, Promise<unknown>>();
const refreshes = background();

/** Whether a reading here may be one observed earlier: a person's read, inside a read request. */
const mayObserve = () => observedReadsAllowed() && inReadMemo();

/** Reads `key` afresh, and keeps the reading unless one started later is already kept. */
async function readAndKeep<T>(key: string, read: () => Promise<T>, now: () => number): Promise<T> {
  const at = now();
  const r = await read();
  const prior = held.get(key);
  if (!prior || prior.at <= at) held.set(key, { reading: r, at });
  return r;
}

/**
 * A person's fresh reading of `key`: every read asking it while one runs shares that one, where it
 * answers what the asker needs; one that does not is followed by a read of its own.
 */
async function readShared<T>(
  key: string,
  read: () => Promise<T>,
  now: () => number,
  covers: (r: T) => boolean,
): Promise<T> {
  const running = reading.get(key) as Promise<T> | undefined;
  if (running) {
    const shared = await running;
    if (covers(shared)) return shared;
    return readShared(key, read, now, covers);
  }
  const started = readAndKeep(key, read, now).finally(() => reading.delete(key));
  reading.set(key, started);
  return started;
}

/**
 * The reading `read` makes under `key` (a project's environment, a storefront binding), as a
 * person's read may be shown it ({@link withObservedReads}): observed earlier where it is still to be
 * trusted and `covers` what this ask needs of it, read afresh otherwise. Anywhere else it is read
 * afresh, and recorded. A reading says itself when it was read; the time it is shown never replaces it.
 */
export async function observedReading<T>(
  key: string,
  read: () => Promise<T>,
  now: () => number = Date.now,
  covers: (r: T) => boolean = () => true,
  page?: PageReading<T>,
): Promise<T> {
  // a release, a gate or a page about one reads what is answered now, never a reading shared or kept
  if (!mayObserve()) return readAndKeep(key, read, now);
  const last = held.get(key);
  const scope = observed.getStore();
  if (scope?.kind === 'page' && page) return pageReading(scope.shown, key, read, now, covers, page);
  const age = last === undefined ? Number.POSITIVE_INFINITY : now() - last.at;
  if (last === undefined || age >= TRUST_MS || !covers(last.reading as T)) {
    // too old to show as what is answered, or never asked this: a person waits for a fresh reading
    return readShared(key, read, now, covers);
  }
  if (age >= FRESH_MS) refresh(key, read, now);
  return last.reading as T;
}

function refresh<T>(key: string, read: () => Promise<T>, now: () => number): void {
  if (reading.has(key)) return;
  refreshes.start(
    () => withoutReadMemo(() => readShared(key, read, now, () => true)),
    (err) => logger.warn({ err, key }, 'a reading refreshed in the background failed'),
  );
}

export interface PageReading<T> {
  what: string;
  unobserved: () => T;
}

function pageReading<T>(
  shown: Map<string, ObservedAt>,
  key: string,
  read: () => Promise<T>,
  now: () => number,
  covers: (r: T) => boolean,
  page: PageReading<T>,
): T {
  const kept = held.get(key);
  const last = kept && covers(kept.reading as T) ? kept : undefined;
  if (last === undefined || now() - last.at >= FRESH_MS) refresh(key, read, now);
  const at = last === undefined ? null : new Date(last.at).toISOString();
  shown.set(page.what, { what: page.what, observedAt: at });
  return last === undefined ? page.unobserved() : (last.reading as T);
}
