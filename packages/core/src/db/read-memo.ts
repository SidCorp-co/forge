import { AsyncLocalStorage } from 'node:async_hooks';
import { frozen } from './frozen.js';
import {
  currentQueryTiming,
  newQueryTiming,
  quietPoints,
  whenQuiet,
  withQueryTiming,
} from './query-timing.js';
import { perSet } from './read-memo-sets.js';
import { isStepOf, learnPath, type Made, mayAsk, type Path, pathOf, stepOf } from './read-order.js';
import { slotsOf } from './read-slots.js';

/** A read's answers are reused inside it, where they cannot change; a write request takes no memo, so a handler reads its own write. */
const memos = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

export function withReadMemo<T>(fn: () => T): T {
  return memos.run(new Map(), fn);
}

export const inReadMemo = (): boolean => memos.getStore() !== undefined;

export function withoutReadMemo<T>(fn: () => T): T {
  return memos.exit(fn);
}

/** Answers are frozen so a caller that writes into one throws instead of changing another's; a failed read is not kept. */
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

export async function perProjectRead<R, V>(
  key: string,
  projectId: string,
  readAll: (projectIds: readonly string[]) => Promise<R[]>,
  projectOf: (row: R) => string,
  answer: (rows: R[]) => V,
): Promise<V> {
  return answer(await rowsPerProject(key, projectId, readAll, projectOf));
}

interface PendingBatch {
  ids: Set<string>;
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, unknown>>;
  done: Promise<ReadonlyMap<string, unknown>>;
  answered: Promise<ReadonlyMap<string, unknown>>;
}

const across = new WeakMap<Map<string, Promise<unknown>>, ReadonlySet<string>>();

interface Flow {
  id: string;
  path: Path | undefined;
  asks: Map<string, number>;
  waiting: Map<string, number>;
  made: Made[];
}

const flowsOf = new WeakMap<Map<string, Promise<unknown>>, Set<Flow>>();
const inFlow = new AsyncLocalStorage<Flow>();

export function readAcross<P, T>(
  projects: readonly P[],
  idOf: (project: P) => string,
  read: (project: P) => Promise<T>,
  name = 'read',
): Promise<T[]> {
  const memo = memos.getStore();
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
  return reads.finally(() => {
    for (const f of flows) learnPath(name, f.id, f.made);
  });
}

export function readsAcrossProjects(): boolean {
  const memo = memos.getStore();
  return memo !== undefined && (across.get(memo)?.size ?? 0) > 1;
}

const askersOf = new WeakMap<Map<string, Promise<unknown>>, Map<string, number>>();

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

/** A read by id waits for reads that, by their last path, ask the key later, so a key two projects reach at different steps is still read once. */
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

const MOST_READS = 1_000_000;
const HELD_IN_ORDER = 2 * MOST_READS;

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

function hold(
  memo: Map<string, Promise<unknown>>,
  key: string,
  id: string,
  batch: PendingBatch,
): void {
  slotsOf(memo, key).set(id, batch.answered);
}

const batches = new WeakMap<Map<string, Promise<unknown>>, Map<string, PendingBatch>>();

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
    const held = byProject || !inFlow.getStore() ? undefined : heldFor(memo, key);
    whenQuiet(() => {
      open.delete(key);
      if (byProject) {
        const slots = slotsOf(memo, key);
        for (const id of across.get(memo) ?? []) {
          if (pending.ids.has(id) || slots.has(id)) continue;
          pending.ids.add(id);
          hold(memo, key, id, pending);
        }
      }
      if (pending.ids.size === 0) resolve(new Map());
      else inFlow.exit(() => Promise.resolve(pending.read([...pending.ids]))).then(resolve, reject);
    }, held);
  });
  pending.answered = pending.done.then((m) => {
    for (const v of m.values()) frozen(v);
    return m;
  });
  pending.answered.catch(() => {
    const slots = slotsOf(memo, key);
    for (const id of pending.ids) if (slots.get(id) === pending.answered) slots.delete(id);
  });
  open.set(key, pending);
  return pending;
}

export function memoizedPerId<V>(
  key: string,
  ids: readonly string[],
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<Map<string, V>> {
  return perId(key, ids, read, false);
}

export function gatheredPerId<V>(
  key: string,
  ids: readonly string[],
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<Map<string, V>> {
  return perId(key, ids, read, false, true);
}

const itemsOf = new WeakMap<Map<string, Promise<unknown>>, Map<string, Map<string, unknown>>>();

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
  gathered = false,
): Promise<Map<string, V>> {
  const memo = memos.getStore();
  // no id asks nothing: a read is never sent for an empty list (`IN ()` is no statement)
  if (!memo) return ids.length === 0 ? new Map() : new Map(await read(ids));
  const unique = [...new Set(ids)];
  // A request reading one project at most reads each ask as it comes: holding for a quiet point would wait on the slowest statement for little saved.
  const alone = (across.get(memo)?.size ?? 0) <= 1;
  if (alone && !gathered) return perSet(memo, key, unique, read);
  const step = asked(memo, key);
  const slots = slotsOf(memo, key);
  const missing = unique.filter((id) => !slots.has(id));
  if (missing.length > 0) {
    const batch = batchOf(memo, key, read, byProject);
    for (const id of missing) {
      batch.ids.add(id);
      hold(memo, key, id, batch);
    }
  } else if (!alone) {
    await waitingOn(step, () => new Promise<void>((answered) => whenQuiet(answered)));
  }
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

const producing = new AsyncLocalStorage<ReadonlySet<string>>();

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

export function heldRead<T>(key: string): Promise<T> | undefined {
  if (producing.getStore()?.has(key)) return undefined;
  return memos.getStore()?.get(key) as Promise<T> | undefined;
}

let statementsSent = 0;

export function rowsPerId<R>(
  key: string,
  ids: readonly string[],
  fetch: (ids: readonly string[]) => PromiseLike<R[]>,
  idOf: (row: R) => string,
): Promise<R[]> {
  return rowsOf(key, ids, fetch, idOf, false);
}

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

export function rowsPerProject<R>(
  key: string,
  projectId: string,
  fetch: (projectIds: readonly string[]) => PromiseLike<R[]>,
  projectOf: (row: R) => string,
): Promise<R[]> {
  return rowsOf(key, [projectId], fetch, projectOf, true);
}

export async function onePerId<V>(
  key: string,
  id: string,
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<V | undefined> {
  return (await memoizedPerId(key, [id], read)).get(id);
}

export async function onePerProject<V>(
  key: string,
  projectId: string,
  read: (projectIds: readonly string[]) => Promise<ReadonlyMap<string, V>>,
): Promise<V | undefined> {
  return (await memoizedPerProject(key, [projectId], read)).get(projectId);
}

export const idOfParts = (...parts: readonly string[]): string => parts.join('\u0001');

export const partsOf = (id: string): string[] => id.split('\u0001');
