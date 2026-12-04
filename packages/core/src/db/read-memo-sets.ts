// The sets of ids a request's `memoizedPerId` asks were read for, kept so a narrower ask is answered
// from a wider one already held (`db/read-memo.ts:perSet`, ISS-1579): a requirement's standing asks
// the changes to every issue it traces, and the issues' own standing, in the same request, asks the
// unshipped ones among them. A read whose answer for an id does not depend on the ids it was asked
// with (perSet's own condition) answers the narrower ask alike, so it is not sent again.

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

/** Keeps the answer read for `set` under `key`, in the memo under `slot` and beside the sets a narrower ask may reuse. */
export function keepSet(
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
  // a read that fails is not kept: a later ask reads its ids again
  held.catch(() => list.splice(list.indexOf(kept), 1));
}

/** The answer of an earlier ask under `key` whose ids include every one of `set`, where one does. */
export function supersetHeld<V>(
  memo: Map<string, Promise<unknown>>,
  key: string,
  set: readonly string[],
): Promise<ReadonlyMap<string, V>> | undefined {
  const found = heldSets(memo, key).find((h) => set.every((id) => h.ids.has(id)));
  return found?.held as Promise<ReadonlyMap<string, V>> | undefined;
}
