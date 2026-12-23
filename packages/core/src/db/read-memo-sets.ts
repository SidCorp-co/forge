// Held sets of ids, so a narrower ask is answered from a wider one (`db/read-memo.ts`, ISS-1579).

import { createHash } from 'node:crypto';
import { frozen } from './frozen.js';

type Held = { ids: ReadonlySet<string>; held: Promise<ReadonlyMap<string, unknown>> };

const setsOf = new WeakMap<Map<string, Promise<unknown>>, Map<string, Held[]>>();

function heldSets(memo: Map<string, Promise<unknown>>, key: string): Held[] {
  let byKey = setsOf.get(memo);
  if (!byKey) {
    byKey = new Map();
    setsOf.set(memo, byKey);
  }
  let list = byKey.get(key);
  if (!list) {
    list = [];
    byKey.set(key, list);
  }
  return list;
}

function keepSet(
  memo: Map<string, Promise<unknown>>,
  slot: string,
  key: string,
  set: readonly string[],
  held: Promise<ReadonlyMap<string, unknown>>,
): void {
  memo.set(slot, held);
  const kept = { ids: new Set(set), held };
  const list = heldSets(memo, key);
  list.push(kept);
  held.catch(() => list.splice(list.indexOf(kept), 1));
}

function supersetHeld<V>(
  memo: Map<string, Promise<unknown>>,
  key: string,
  set: readonly string[],
): Promise<ReadonlyMap<string, V>> | undefined {
  const found = heldSets(memo, key).find((h) => set.every((id) => h.ids.has(id)));
  return found?.held as Promise<ReadonlyMap<string, V>> | undefined;
}

export function perSet<V>(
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
