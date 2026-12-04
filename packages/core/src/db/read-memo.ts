import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { frozen } from './frozen.js';
import {
  currentQueryTiming,
  newQueryTiming,
  quietPoints,
  whenQuiet,
  withQueryTiming,
} from './query-timing.js';
import { keepSet, supersetHeld } from './read-memo-sets.js';
import { isStepOf, learnPath, type Made, mayAsk, type Path, pathOf, stepOf } from './read-order.js';
import { slotsOf } from './read-slots.js';

/**
 * One read request's answers to the lookups its handlers repeat: who the caller is in a project,
 * the project's configuration document, its issue prefix. A page's reads ask these again for every
 * list they assemble (a project's needs-you asks its access twelve times), and each ask was a round
 * trip that held a pool connection. Inside a read the answer cannot change, so the first ask is
 * reused; a write request takes no memo, so a handler that changes one of these reads its own write.
 */
const memos = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

/** Runs `fn` with a fresh memo every {@link memoizedRead} inside it shares. */
export function withReadMemo<T>(fn: () => T): T {
  return memos.run(new Map(), fn);
}

/** Whether this code runs inside a read request's memo: a read, which changes nothing it reads. */
export const inReadMemo = (): boolean => memos.getStore() !== undefined;

/** Runs `fn` outside any read's memo: work a read starts and does not wait for reads afresh. */
export function withoutReadMemo<T>(fn: () => T): T {
  return memos.exit(fn);
}

/**
 * `read()` once per `key` inside a {@link withReadMemo} scope, and every time outside one. Every caller
 * is handed the one answer, made read-only (`db/frozen.ts`): a caller that writes into it throws
 * there, so it can never change another caller's answer, and nothing is copied per ask (ISS-1070
 * r6). A read that fails is not kept, so the next ask tries again and fails on its own.
 */
export function memoizedRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const memo = memos.getStore();
  if (!memo) return read();
  let held = memo.get(key) as Promise<T> | undefined;
  if (!held) {
    // a query builder sends its statement again on every `then`: send it once
    held = Promise.resolve(read()).then(frozen);
    memo.set(key, held);
    held.catch(() => memo.delete(key));
  }
  return held;
}

/**
 * One project's answer to a read that `readAll` makes for any set of projects: every project asked
 * under `key` before the request's quiet point is read in one statement ({@link rowsPerProject}), and
 * `answer` is handed this project's rows in the order `readAll` sent them, so a project read alone and
 * read beside others answers alike. Outside a scope, every ask reads its own project.
 */
export async function perProjectRead<R, V>(
  key: string,
  projectId: string,
  readAll: (projectIds: readonly string[]) => Promise<R[]>,
  projectOf: (row: R) => string,
  answer: (rows: R[]) => V,
): Promise<V> {
  return answer(await rowsPerProject(key, projectId, readAll, projectOf));
}

/** The ids asked under one key before the request's next quiet point, read together there. */
interface PendingBatch {
  ids: Set<string>;
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, unknown>>;
  done: Promise<ReadonlyMap<string, unknown>>;
  /** What `done` answers, each value made read-only once: what every id of the batch is held as. */
  answered: Promise<ReadonlyMap<string, unknown>>;
}

/** The projects a read across projects declared in each memo ({@link readAcross}). */
const across = new WeakMap<Map<string, Promise<unknown>>, ReadonlySet<string>>();

/**
 * One project's read inside a {@link readAcross}: how many times it has asked each key, the asks it
 * waits on now and every ask it made, each a {@link stepOf} with the quiet point it was made at.
 */
interface Flow {
  id: string;
  /** The way this project's read went last time ({@link Path}), undefined before its first. */
  path: Path | undefined;
  asks: Map<string, number>;
  waiting: Map<string, number>;
  made: Made[];
}

/** The projects' reads of each memo's {@link readAcross} still running. */
const flowsOf = new WeakMap<Map<string, Promise<unknown>>, Set<Flow>>();
const inFlow = new AsyncLocalStorage<Flow>();

/**
 * `read` for each of a person's projects, side by side, inside a {@link withReadMemo} scope
 * (`development/needs-you-viewer.ts:readNeedsYouAcross`, the home). A read keyed by project
 * ({@link memoizedPerProject}, {@link rowsPerProject}) reads every one of them in its one statement,
 * so a project whose read reaches it later than the others finds its answer held. A read keyed by
 * id waits, while another project's read can still go on, for every running project's read to ask
 * it, so a project that reaches it a step later than another asks in the same statement: the count
 * of statements does not grow with the projects (ISS-1070 r6). It admits nothing: a project's answer
 * is only ever handed to that project's own read, which its caller has already checked. Outside a
 * scope it opens one of its own for the call.
 */
export function readAcross<P, T>(
  projects: readonly P[],
  idOf: (project: P) => string,
  read: (project: P) => Promise<T>,
  /**
   * Names the read, so the way its code goes for each project ({@link Path}) is kept apart from
   * another read's (ISS-1070 r10).
   */
  name = 'read',
): Promise<T[]> {
  const memo = memos.getStore();
  // outside a request the read opens a scope of its own, so its projects still batch rather than
  // each send its own hundred statements at once to the pool
  if (!memo) {
    const own = () => withReadMemo(() => readAcross(projects, idOf, read, name));
    return currentQueryTiming() ? own() : withQueryTiming(newQueryTiming(), own);
  }
  across.set(memo, new Set([...(across.get(memo) ?? []), ...projects.map(idOf)]));
  let running = flowsOf.get(memo);
  if (!running) {
    running = new Set();
    flowsOf.set(memo, running);
  }
  const live = running;
  const flows = projects.map(
    (p): Flow => ({
      id: idOf(p),
      path: pathOf(name, idOf(p)),
      asks: new Map(),
      waiting: new Map(),
      made: [],
    }),
  );
  const reads = Promise.all(
    projects.map((p, i) => {
      const flow = flows[i] as Flow;
      live.add(flow);
      return inFlow.run(flow, () => read(p)).finally(() => live.delete(flow));
    }),
  );
  // each project's read teaches its own way, what it asked after what (ISS-1070 r15)
  return reads.finally(() => {
    for (const f of flows) learnPath(name, f.id, f.made);
  });
}

/**
 * Whether this code runs inside a read of more than one project ({@link readAcross}): there every ask
 * made before a quiet point under one key is one statement, so a read may ask ahead of its need.
 */
export function readsAcrossProjects(): boolean {
  const memo = memos.getStore();
  return memo !== undefined && (across.get(memo)?.size ?? 0) > 1;
}

/** How many projects' reads of each memo have asked each key. */
const askersOf = new WeakMap<Map<string, Promise<unknown>>, Map<string, number>>();

/**
 * Records that the project's read running this code asks `key` again, where one does, and answers
 * the step it asks at.
 */
function asked(memo: Map<string, Promise<unknown>>, key: string): string | undefined {
  const flow = inFlow.getStore();
  if (!flow) return undefined;
  const n = (flow.asks.get(key) ?? 0) + 1;
  flow.asks.set(key, n);
  const step = stepOf(key, n);
  flow.made.push({ step, at: quietPoints() });
  if (n === 1) {
    let askers = askersOf.get(memo);
    if (!askers) {
      askers = new Map();
      askersOf.set(memo, askers);
    }
    askers.set(key, (askers.get(key) ?? 0) + 1);
  }
  return step;
}

/**
 * How long a read by id asked by a project's read waits (`db/query-timing.ts:whenQuiet`): not at all
 * once no other project's read still running may ask it. A read waiting on something else that, as
 * its project's last read shows ({@link Path}), asks the key after it holds the key past every key only
 * one that never asked it may ask: the batch is read once the reads a step behind have reached it,
 * so a key two projects reach at different steps, or ask again further on, is still read once
 * (ISS-1070 r9). Among keys held alike, those most reads asked are read first: the reads on the path
 * most of them take go on together, and a read off it joins them where the paths meet.
 */
const heldFor = (memo: Map<string, Promise<unknown>>, key: string) => () => {
  const fewer = MOST_READS - (askersOf.get(memo)?.get(key) ?? 0);
  let held = 0;
  for (const f of flowsOf.get(memo) ?? []) {
    if ([...f.waiting.keys()].some((w) => isStepOf(w, key))) continue;
    const made = f.asks.get(key) ?? 0;
    const may = mayAsk(f.path, f.waiting.keys(), key, made);
    if (may === 'yes') return HELD_IN_ORDER + fewer;
    // where its last read says nothing, a read that has never asked the key may
    if (may === 'unknown' && made === 0) held = fewer;
  }
  return held;
};

/** Above how many project reads ask any one key, so a key more of them asked holds less. */
const MOST_READS = 1_000_000;
/** What a key a running read is known to ask later holds for: past any key one only may. */
const HELD_IN_ORDER = 2 * MOST_READS;

/** Runs `fn` as a wait of the project's read running this code on `step`, where one does. */
async function waitingOn<T>(step: string | undefined, fn: () => Promise<T>): Promise<T> {
  const flow = inFlow.getStore();
  if (!flow || step === undefined) return fn();
  flow.waiting.set(step, (flow.waiting.get(step) ?? 0) + 1);
  try {
    return await fn();
  } finally {
    const n = (flow.waiting.get(step) ?? 1) - 1;
    if (n > 0) flow.waiting.set(step, n);
    else flow.waiting.delete(step);
  }
}

/**
 * Holds `id` under `key` as its batch's answer: one promise and one freeze a batch, not one an id, so
 * a person's twelve projects asking four thousand issues wait on a handful of promises (ISS-1070 r6).
 */
function hold(
  memo: Map<string, Promise<unknown>>,
  key: string,
  id: string,
  batch: PendingBatch,
): void {
  slotsOf(memo, key).set(id, batch.answered);
}

const batches = new WeakMap<Map<string, Promise<unknown>>, Map<string, PendingBatch>>();

/**
 * The batch of `key` gathering now, opened on its first ask and read at the request's next quiet
 * point (`db/query-timing.ts:whenQuiet`): every concurrent read has then asked what it can ask before
 * an answer it waits on, so each project's read of a person's projects asks into one statement
 * however many statements it sent before. The first asker's `read` reads for all of them: a key
 * names one read.
 */
function batchOf(
  memo: Map<string, Promise<unknown>>,
  key: string,
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, unknown>>,
  byProject: boolean,
): PendingBatch {
  let open = batches.get(memo);
  if (!open) {
    open = new Map();
    batches.set(memo, open);
  }
  const held = open.get(key);
  if (held) return held;
  const pending = { ids: new Set<string>(), read } as PendingBatch;
  pending.done = new Promise((resolve, reject) => {
    // a read by project reads every declared project at once; a read by id a project's read asked
    // waits for the reads that have yet to ask it ({@link readAcross})
    const held = byProject || !inFlow.getStore() ? undefined : heldFor(memo, key);
    whenQuiet(() => {
      open.delete(key);
      // a read by project reads every project the read across declared and nothing holds yet
      if (byProject) {
        const slots = slotsOf(memo, key);
        for (const id of across.get(memo) ?? []) {
          if (pending.ids.has(id) || slots.has(id)) continue;
          pending.ids.add(id);
          hold(memo, key, id, pending);
        }
      }
      // what the read asks in turn is the batch's, not the project's read that opened it
      if (pending.ids.size === 0) resolve(new Map());
      else inFlow.exit(() => Promise.resolve(pending.read([...pending.ids]))).then(resolve, reject);
    }, held);
  });
  pending.answered = pending.done.then((m) => {
    for (const v of m.values()) frozen(v);
    return m;
  });
  // a read that fails is not kept: each id it held is asked again by the next read
  pending.answered.catch(() => {
    const slots = slotsOf(memo, key);
    for (const id of pending.ids) if (slots.get(id) === pending.answered) slots.delete(id);
  });
  open.set(key, pending);
  return pending;
}

/**
 * `read(ids)` keyed per id inside a {@link withReadMemo} scope: an id an earlier ask under `key`
 * already read is answered from that read, and the rest of every ask made before the request's next
 * quiet point are read together, in one statement. A read whose answer for an id does not depend on
 * which other ids it was asked with (a row per issue, filtered by the issue's own id) may take it, so
 * two reads over overlapping sets of issues in one request (Needs you's open issues and the issues
 * its requirements trace), and each project's read of a person's projects read side by side, send
 * each fact once (ISS-1070 r6). The answer holds the ids in the order asked; outside a scope, `read`
 * answers every id itself.
 */
export function memoizedPerId<V>(
  key: string,
  ids: readonly string[],
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<Map<string, V>> {
  return perId(key, ids, read, false);
}

/** The items each memo's {@link memoizedPerItem} reads were asked with, by key and id. */
const itemsOf = new WeakMap<Map<string, Promise<unknown>>, Map<string, Map<string, unknown>>>();

/**
 * {@link memoizedPerId} for a read that needs each item, not only its id (a run's row, which its
 * tables are read from): every item asked under `key` in the read is held by its id, and the batch
 * reads the items of the ids it gathered. An item's answer must depend on that item alone.
 */
export function memoizedPerItem<I, V>(
  key: string,
  items: readonly I[],
  idOf: (item: I) => string,
  read: (items: readonly I[]) => Promise<ReadonlyMap<string, V>>,
): Promise<Map<string, V>> {
  const memo = memos.getStore();
  if (!memo)
    return items.length === 0 ? Promise.resolve(new Map()) : read(items).then((m) => new Map(m));
  let byKey = itemsOf.get(memo);
  if (!byKey) {
    byKey = new Map();
    itemsOf.set(memo, byKey);
  }
  let held = byKey.get(key);
  if (!held) {
    held = new Map();
    byKey.set(key, held);
  }
  const registry = held;
  for (const item of items) if (!registry.has(idOf(item))) registry.set(idOf(item), item);
  return memoizedPerId(key, items.map(idOf), (ids) => read(ids.map((id) => registry.get(id) as I)));
}

/**
 * {@link memoizedPerId} for a read made inside one project (`read(projectId, ids)`): each id is held
 * as the project's, and the asks of every project's read are answered by one batch, which reads each
 * project's ids with that project's read. One key serves every project, so a read across projects
 * waits on it as on any key they share ({@link readAcross}).
 */
export async function memoizedInProject<V>(
  key: string,
  projectId: string,
  ids: readonly string[],
  read: (projectId: string, ids: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<Map<string, V>> {
  const held = await memoizedPerId(
    key,
    ids.map((id) => idOfParts(projectId, id)),
    async (some) => {
      const byProject = new Map<string, string[]>();
      for (const part of some) {
        const [project, id] = partsOf(part) as [string, string];
        byProject.set(project, [...(byProject.get(project) ?? []), id]);
      }
      const out = new Map<string, V>();
      await Promise.all(
        [...byProject].map(async ([project, own]) => {
          for (const [id, v] of await read(project, own)) out.set(idOfParts(project, id), v);
        }),
      );
      return out;
    },
  );
  return new Map([...held].map(([part, v]) => [partsOf(part)[1] as string, v]));
}

/**
 * {@link memoizedPerId} over project ids: a read keyed by project, which reads with them every
 * project the read across projects declared ({@link readAcross}).
 */
export function memoizedPerProject<V>(
  key: string,
  projectIds: readonly string[],
  read: (projectIds: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<Map<string, V>> {
  return perId(key, projectIds, read, true);
}

async function perId<V>(
  key: string,
  ids: readonly string[],
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, V>>,
  byProject: boolean,
): Promise<Map<string, V>> {
  const memo = memos.getStore();
  // no id asks nothing: a read is never sent for an empty list (`IN ()` is no statement)
  if (!memo) return ids.length === 0 ? new Map() : new Map(await read(ids));
  const unique = [...new Set(ids)];
  // a request reading one project at most has no other project's read to wait for
  if ((across.get(memo)?.size ?? 0) <= 1) return perSet(memo, key, unique, read);
  const step = asked(memo, key);
  const slots = slotsOf(memo, key);
  const missing = unique.filter((id) => !slots.has(id));
  if (missing.length > 0) {
    const batch = batchOf(memo, key, read, byProject);
    for (const id of missing) {
      batch.ids.add(id);
      hold(memo, key, id, batch);
    }
  } else {
    // an ask answered from what is held still waits for the quiet point, as one that reads does: the
    // reads of a person's projects then ask each fact in the same wave, whichever asked it first
    await waitingOn(step, () => new Promise<void>((answered) => whenQuiet(answered)));
  }
  // each id waits on its batch's answer: a handful of batches however many ids
  const held = unique.map((id) => slots.get(id) as Promise<ReadonlyMap<string, V>>);
  const batchesOf = [...new Set(held)];
  const answers = new Map(
    (await waitingOn(step, () => Promise.all(batchesOf))).map((m, i) => [
      batchesOf[i] as Promise<unknown>,
      m,
    ]),
  );
  const out = new Map<string, V>();
  unique.forEach((id, i) => {
    const m = answers.get(held[i] as Promise<unknown>);
    if (m?.has(id)) out.set(id, m.get(id) as V);
  });
  return out;
}

/**
 * A request that reads one project at most (a project's own page, or a person in one project) reads
 * each ask as it comes, once for each distinct set of ids under `key`, beside the request's other
 * statements: held for a quiet point, every batch waits on the slowest statement in flight and the
 * work of its answer stops overlapping the rest, for a handful of statements saved (ISS-1070 r6).
 * It is keyed by the whole set, as r5's per-set read was: an ask whose ids another ask read in part
 * reads them again, so how many statements a read sends never hangs on which ask came first.
 */
function perSet<V>(
  memo: Map<string, Promise<unknown>>,
  key: string,
  unique: readonly string[],
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<Map<string, V>> {
  if (unique.length === 0) return Promise.resolve(new Map());
  const set = [...unique].sort();
  const slot = `${key}\u0002${createHash('sha1').update(set.join(',')).digest('hex')}`;
  let held = memo.get(slot) as Promise<ReadonlyMap<string, V>> | undefined;
  held ??= supersetHeld<V>(memo, key, set);
  if (!held) {
    held = Promise.resolve(read(set)).then((m) => {
      for (const v of m.values()) frozen(v);
      return m;
    });
    keepSet(memo, slot, key, set, held);
    held.catch(() => memo.delete(slot));
  }
  return held.then((m) => {
    const out = new Map<string, V>();
    for (const id of unique) if (m.has(id)) out.set(id, m.get(id) as V);
    return out;
  });
}

const producing = new AsyncLocalStorage<ReadonlySet<string>>();

/**
 * Offers what `produce` answers under `key` to later asks in this read ({@link heldRead}), where a
 * read assembles a model a second read would otherwise build again from its own statements. Inside
 * `produce` the key is not held, so a read it reaches never waits on its own answer.
 */
export function offerRead<T>(key: string, produce: () => Promise<T>): Promise<T> {
  const memo = memos.getStore();
  const inside = new Set([...(producing.getStore() ?? []), key]);
  const made = producing.run(inside, produce);
  if (memo && !memo.has(key)) {
    memo.set(key, made);
    made.catch(() => memo.delete(key));
  }
  return made;
}

/** What an earlier {@link offerRead} in this read holds under `key`, or undefined where none does. */
export function heldRead<T>(key: string): Promise<T> | undefined {
  if (producing.getStore()?.has(key)) return undefined;
  return memos.getStore()?.get(key) as Promise<T> | undefined;
}

/** How many reads {@link rowsPerId} has sent, so rows of an earlier one sort before a later's. */
let statementsSent = 0;

/**
 * The rows `fetch` answers for `ids`, where each row belongs to the one id `idOf` names and a row's
 * presence does not depend on which other ids were asked: asked by several reads before a quiet
 * point (each project's read of a person's projects), one statement answers all of them
 * (`memoizedPerId`). Each id's rows come back in the order `fetch` sent them; an id read in an
 * earlier statement comes before one read in a later.
 */
export function rowsPerId<R>(
  key: string,
  ids: readonly string[],
  fetch: (ids: readonly string[]) => PromiseLike<R[]>,
  idOf: (row: R) => string,
): Promise<R[]> {
  return rowsOf(key, ids, fetch, idOf, false);
}

/**
 * One id's rows of one statement: the statement's whole answer, shared by every id it read, and
 * where in it this id's rows stand. No wrapper an row, so a person's twelve projects asking fifty
 * thousand rows build no object for each (ISS-1070 r11).
 */
interface RowsOfId<R> {
  sent: number;
  rows: readonly R[];
  at: readonly number[];
}

async function rowsOf<R>(
  key: string,
  ids: readonly string[],
  fetch: (ids: readonly string[]) => PromiseLike<R[]>,
  idOf: (row: R) => string,
  byProject: boolean,
): Promise<R[]> {
  const byId = await perId<RowsOfId<R>>(
    key,
    ids,
    async (some) => {
      const sent = ++statementsSent;
      const rows = await fetch(some);
      const at = new Map<string, number[]>(some.map((id) => [id, []]));
      rows.forEach((row, i) => {
        at.get(idOf(row))?.push(i);
      });
      return new Map([...at].map(([id, own]) => [id, { sent, rows, at: own }]));
    },
    byProject,
  );
  // each statement's rows in the order it sent them, an earlier statement's first
  const statements = new Map<number, { rows: readonly R[]; at: number[] }>();
  for (const { sent, rows, at } of byId.values()) {
    const held = statements.get(sent);
    if (!held) statements.set(sent, { rows, at: [...at] });
    else for (const i of at) held.at.push(i);
  }
  const out: R[] = [];
  for (const sent of [...statements.keys()].sort((a, b) => a - b)) {
    const { rows, at } = statements.get(sent) as { rows: readonly R[]; at: number[] };
    for (const i of Int32Array.from(at).sort()) out.push(rows[i] as R);
  }
  return out;
}

/**
 * The rows `fetch` answers for `projectId`, every project asked before the request's quiet point,
 * and every project a read across declared ({@link readAcross}), read in one statement, in the
 * order `fetch` sent them.
 */
export function rowsPerProject<R>(
  key: string,
  projectId: string,
  fetch: (projectIds: readonly string[]) => PromiseLike<R[]>,
  projectOf: (row: R) => string,
): Promise<R[]> {
  return rowsOf(key, [projectId], fetch, projectOf, true);
}

/**
 * What `read` answers for `id`, every id asked under `key` before the request's quiet point read in
 * one statement ({@link memoizedPerId}); undefined where `read` holds no answer for it.
 */
export async function onePerId<V>(
  key: string,
  id: string,
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<V | undefined> {
  return (await memoizedPerId(key, [id], read)).get(id);
}

/** {@link onePerId} keyed by project: it reads with it every project a read across declared. */
export async function onePerProject<V>(
  key: string,
  projectId: string,
  read: (projectIds: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<V | undefined> {
  return (await memoizedPerProject(key, [projectId], read)).get(projectId);
}

/** One id for {@link onePerId} made of several parts, a project and a version say ({@link partsOf}). */
export const idOfParts = (...parts: readonly string[]): string => parts.join('\u0001');

/** The parts {@link idOfParts} joined. */
export const partsOf = (id: string): string[] => id.split('\u0001');
