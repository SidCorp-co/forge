// The verdict (ISS-2207 c8) and the owed read (ISS-2304 r13) answer from a kept composition unless a counted write postdates it (ISS-2283 c113); once a reader asked, such a write starts composing it again (r14).

import { AsyncLocalStorage } from 'node:async_hooks';
import { liftPoolShare, type PoolShare, poolShare, withPoolShare } from '../db/pool-share.js';
import { newQueryTiming, withoutQueryTiming, withQueryTiming } from '../db/query-timing.js';
import { withReadMemo } from '../db/read-memo.js';
import { onTableWrite } from '../db/table-writes.js';
import { decisionWrittenBetween } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { type RunSlotsNow, runSlotsOf, slotsFull } from './admissible-line.js';
import { residentMasters } from './live-master.js';
import type { OwedComposed } from './owed-compose.js';
import {
  BUILDER_RUN_ACT,
  composeOwed,
  type MasterRead,
  owedPartsOf,
  ROOM_PARTS,
  workOf,
} from './owed-compose.js';
import {
  OWED_WRITTEN_TABLES,
  owedWrittenBetween,
  roomAskSince,
  roomWrittenBetween,
} from './owed-written.js';
import { mastersPorts } from './ports.js';
import { PENDING_DIGEST } from './verdict.js';

export const OWED_FRESH_MS = 30_000;
export const OWED_STALE_MS = 15 * 60_000;
export const OWED_BUDGET_MS = 3_000;
export const OWED_WRITE_SETTLE_MS = 1_000;
export const OWED_BEHIND_CONNECTIONS = 3;
export const OWED_BEHIND_AT_ONCE = 1;

interface Kept {
  at: number;
  from: number;
  /** Where the room parts were read again over the keep after a room write: from then on (ISS-2304 r21). */
  roomsFrom?: number;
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
  askedSince?: (projectId: string, since: Date) => Promise<boolean>;
  roomWrittenBetween?: (projectId: string, since: Date, until: Date) => Promise<boolean>;
  /** The kept composition with its room parts read again now; null where it holds no parts to reuse. */
  recomposeRooms?: (
    deviceId: string,
    projectId: string,
    from: OwedComposed,
    signal?: AbortSignal,
  ) => Promise<OwedComposed | null>;
  settleMs?: number;
}

type WrittenBetween = OwedCacheDeps['writtenBetween'];

const kept = new Map<string, Kept>();
const composing = new Map<string, Promise<Kept>>();
const composingFrom = new Map<string, number>();

const keyOf = (deviceId: string, projectId: string) => `${deviceId}:${projectId}`;

export function resetOwedCache(): void {
  kept.clear();
  composing.clear();
  composingFrom.clear();
  forgetOwedWrites();
}

function refresh(
  deps: OwedCacheDeps,
  deviceId: string,
  projectId: string,
  behind = false,
  fresh = false,
): Promise<Kept> {
  const key = keyOf(deviceId, projectId);
  const running = fresh ? undefined : composing.get(key);
  if (running) {
    if (!behind) liftBehind(key);
    return running;
  }
  let from = deps.now();
  let run: Promise<Kept> | undefined;
  let begun = false;
  const compose = () => {
    from = deps.now();
    begun = true;
    if (run && composing.get(key) === run) composingFrom.set(key, from);
    return deps.compose(deviceId, projectId);
  };
  const started = behind
    ? composeBehind(key, () => withoutQueryTiming(() => withQueryTiming(newQueryTiming(), compose)))
    : compose();
  run = started.then((composed): Kept => {
    const done = { at: deps.now(), from, composed };
    if ((kept.get(key)?.from ?? Number.NEGATIVE_INFINITY) <= from) kept.set(key, done);
    return done;
  });
  composing.set(key, run);
  if (begun) composingFrom.set(key, from);
  const ours = run;
  ours
    .catch((err: unknown) => {
      logger.warn({ err, projectId }, 'owed-cache: composing the owed work failed');
    })
    .finally(() => {
      if (composing.get(key) !== ours) return;
      composing.delete(key);
      composingFrom.delete(key);
    });
  return ours;
}

// one rule for both readers: no older than OWED_STALE_MS, `asked` (and outdated) once a room ask came since its rooms were read, and `outdated` once a counted write came since (up to lagMs ago); refreshed behind once past OWED_FRESH_MS
async function servable(
  deps: OwedCacheDeps,
  deviceId: string,
  projectId: string,
  written: WrittenBetween,
  lagMs: number,
): Promise<{ held: Kept; outdated: boolean; asked?: true } | null> {
  watchWrites();
  readAt.set(keyOf(deviceId, projectId), deps.now());
  const held = kept.get(keyOf(deviceId, projectId));
  if (!held) return null;
  const now = deps.now();
  const age = now - held.at;
  if (age > OWED_STALE_MS) return null;
  if (await askedSince(deps, projectId, held.roomsFrom ?? held.from))
    return { held, outdated: true, asked: true };
  if (await writtenSince(written, projectId, held.from, now - lagMs))
    return { held, outdated: true };
  if (age > OWED_FRESH_MS) void refresh(deps, deviceId, projectId, true).catch(() => {});
  return { held, outdated: false };
}

async function askedSince(deps: OwedCacheDeps, projectId: string, from: number): Promise<boolean> {
  if (!deps.askedSince) return false;
  return deps.askedSince(projectId, new Date(from)).catch((err: unknown) => {
    logger.warn({ err, projectId }, 'owed-cache: the room-ask read failed; composing again');
    return true;
  });
}

async function runningPredatesAsk(
  deps: OwedCacheDeps,
  deviceId: string,
  projectId: string,
): Promise<boolean> {
  const begun = composingFrom.get(keyOf(deviceId, projectId));
  return begun !== undefined && (await askedSince(deps, projectId, begun));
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
  askedSince: roomAskSince,
  roomWrittenBetween,
  recomposeRooms: async (deviceId, projectId, from, signal) => {
    const parts = owedPartsOf(from);
    if (!parts) return null;
    return withReadMemo(() =>
      composeOwed(deviceId, projectId, signal, { parts, reread: ROOM_PARTS }),
    );
  },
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
  const served = await servable(deps, deviceId, projectId, deps.decidedBetween, OWED_FRESH_MS);
  const held = served?.outdated ? null : served?.held;
  if (held) {
    const served = await asNow(deps, deviceId, projectId, held.composed);
    return workOf(served, projectId, lastDigest, whole);
  }
  const fresh = await runningPredatesAsk(deps, deviceId, projectId);
  const pending = refresh(deps, deviceId, projectId, false, fresh).catch((): null => null);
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
    !(await askedSince(deps, projectId, last.roomsFrom ?? last.from)) &&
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

// a room line or post since the keep may change what a room is owed, so only writes off the rooms are answered from it; the one composition after them goes at once, out of turn but in its pool share, so the reader's own statements are not queued behind it (ISS-2304 r19)
function recomposeForReader(deps: OwedCacheDeps, deviceId: string, projectId: string): void {
  void (async () => {
    const begun = composingFrom.get(keyOf(deviceId, projectId));
    const stale =
      begun !== undefined &&
      (await writtenSince(deps.writtenBetween, projectId, begun, deps.now()));
    void refresh(deps, deviceId, projectId, true, stale).catch(() => {});
    startBehind(keyOf(deviceId, projectId));
  })().catch(() => {});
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
  const served = await servable(deps, deviceId, projectId, deps.writtenBetween, 0);
  signal?.throwIfAborted();
  const asked = deps.now();
  const roomWritten =
    served?.asked === true ||
    (served?.outdated === true &&
      (await writtenSince(
        deps.roomWrittenBetween,
        projectId,
        served.held.roomsFrom ?? served.held.from,
        asked,
      )));
  signal?.throwIfAborted();
  if (served && !roomWritten) {
    const { held } = served;
    if (served.outdated) recomposeForReader(deps, deviceId, projectId);
    const composed = await asNow(deps, deviceId, projectId, held.composed);
    return { composed, composedAt: new Date(held.from) };
  }
  // a room write since the keep shows at once: the room parts are read again in the request over the kept rest, the rest composed behind as for any write (ISS-2304 r21)
  const rooms =
    served && deps.recomposeRooms
      ? await deps.recomposeRooms(deviceId, projectId, served.held.composed, signal)
      : null;
  if (served && rooms) {
    const key = keyOf(deviceId, projectId);
    if (kept.get(key) === served.held)
      kept.set(key, { ...served.held, roomsFrom: asked, composed: rooms });
    recomposeForReader(deps, deviceId, projectId);
    signal?.throwIfAborted();
    const composed = await asNow(deps, deviceId, projectId, rooms);
    return { composed, composedAt: new Date(served.held.from) };
  }
  // a composition begun before a write is not waited on only to compose again after it (ISS-2304 c2)
  const begun = composingFrom.get(keyOf(deviceId, projectId));
  const stale =
    begun !== undefined &&
    ((await askedSince(deps, projectId, begun)) ||
      (await writtenSince(deps.writtenBetween, projectId, begun, asked)));
  let got = await refresh(deps, deviceId, projectId, false, stale);
  if (got.from < asked && (await writtenSince(deps.writtenBetween, projectId, got.from, asked)))
    got = await refresh(deps, deviceId, projectId);
  signal?.throwIfAborted();
  return { composed: got.composed, composedAt: new Date(got.from) };
}

export async function composeOwedAtBoot(
  masters: () => Promise<ReadonlyArray<{ projectId: string; deviceId: string }>> = residentMasters,
  deps: OwedCacheDeps = defaults,
): Promise<number> {
  const resident = await masters();
  watchWrites();
  await Promise.all(
    resident.map(({ deviceId, projectId }) =>
      kept.has(keyOf(deviceId, projectId))
        ? null
        : refresh(deps, deviceId, projectId, true).catch(() => null),
    ),
  );
  return resident.length;
}

// the process composes behind for one box and project at a time, its statements under OWED_BEHIND_CONNECTIONS; one a reader joins goes at once, unbounded, out of turn (ISS-2304 c2)
interface BehindTurn {
  go: () => void;
  share: PoolShare | null;
  inTurn: boolean;
  lifted: boolean;
}

const behindTurns = new Map<string, BehindTurn>();
const behindQueue: BehindTurn[] = [];
let behindRunning = 0;

function composeBehind(key: string, compose: () => Promise<OwedComposed>): Promise<OwedComposed> {
  return new Promise<OwedComposed>((resolve, reject) => {
    const turn: BehindTurn = {
      share: null,
      inTurn: false,
      lifted: false,
      go: () =>
        outsideAnyRequest(() => {
          if (!turn.lifted) {
            turn.inTurn = true;
            behindRunning += 1;
            turn.share = poolShare(OWED_BEHIND_CONNECTIONS);
          }
          let run: Promise<OwedComposed>;
          try {
            run = turn.share ? withPoolShare(turn.share, compose) : compose();
          } catch (err) {
            run = Promise.reject(err);
          }
          run.then(resolve, reject).finally(() => {
            if (behindTurns.get(key) === turn) behindTurns.delete(key);
            endTurn(turn);
          });
        }),
    };
    behindTurns.set(key, turn);
    behindQueue.push(turn);
    nextBehind();
  });
}

function endTurn(turn: BehindTurn): void {
  if (!turn.inTurn) return;
  turn.inTurn = false;
  behindRunning -= 1;
  nextBehind();
}

function nextBehind(): void {
  while (behindRunning < OWED_BEHIND_AT_ONCE) {
    const next = behindQueue.shift();
    if (!next) return;
    next.go();
  }
}

function startBehind(key: string): void {
  const turn = behindTurns.get(key);
  const queued = turn ? behindQueue.indexOf(turn) : -1;
  if (!turn || queued < 0) return;
  behindQueue.splice(queued, 1);
  turn.go();
}

function liftBehind(key: string): void {
  const turn = behindTurns.get(key);
  if (!turn || turn.lifted) return;
  turn.lifted = true;
  const queued = behindQueue.indexOf(turn);
  if (queued >= 0) {
    behindQueue.splice(queued, 1);
    turn.go();
    return;
  }
  if (turn.share) liftPoolShare(turn.share);
  endTurn(turn);
}

const readAt = new Map<string, number>();
const writeComposed = new Map<string, Kept>();
let settling: ReturnType<typeof setTimeout> | undefined;
let watching = false;
const outsideAnyRequest = AsyncLocalStorage.snapshot();

function forgetOwedWrites(): void {
  for (const turn of behindTurns.values()) turn.inTurn = false;
  behindTurns.clear();
  behindQueue.length = 0;
  behindRunning = 0;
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
