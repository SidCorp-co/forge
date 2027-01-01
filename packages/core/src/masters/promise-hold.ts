// FB-1682: a room promise can wait on what a hold names; it is due once that happens, never by its time alone.

import { eventsNamed, versionsNamed, watchOne } from './hold-watch.js';
import type { EventWatched, HeldEvents, ReleaseWatched } from './ports.js';

export const PROMISE_WAIT_FORMS =
  '`issue <key> closed` or `issue <key> live` (a release records it), `merge request <number> merged`, `branch <name> moves from <commit>`, `question <id> answered`, `case <id> due`, `variable <KEY> set` (or `set in <environment>`), `secret <scope>/<name> stored`, a release of this project by its version (`release 1.4.0`), several joined with `or`';

/** True where the words name at least one event or release Forge reads; anything else is refused by name. */
export function promiseWaitReadable(condition: string): boolean {
  const named = eventsNamed(condition);
  return versionsNamed(condition).length > 0 || Object.values(named).some((r) => r.length > 0);
}

/** ISS-2288 c135: the parts of a wait joined with `or` that name nothing Forge reads, so the answer names them. */
export function unreadWaitParts(condition: string): string[] {
  return condition
    .split(/\s+or\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !promiseWaitReadable(part));
}

export function promiseWaitsRead(conditions: readonly string[]): {
  versions: string[];
  events: HeldEvents | null;
} {
  const versions = [...new Set(conditions.flatMap(versionsNamed))];
  const all = conditions.map(eventsNamed);
  const events = Object.fromEntries(
    (Object.keys(eventsNamed(null)) as (keyof HeldEvents)[]).map((k) => [
      k,
      [...new Set(all.flatMap((e) => e[k]))],
    ]),
  ) as HeldEvents;
  return { versions, events: Object.values(events).some((r) => r.length > 0) ? events : null };
}

const said = (es: readonly EventWatched[], field: 'state' | 'unread') =>
  es.map((e) => `${e.said ?? e.what} (${e[field]})`).join(', ');

/** Whether a promise waiting on `condition` is due now, and what the brief says of its wait. */
export function promiseWaitDue(
  condition: string,
  pastItsTime: boolean,
  releases: readonly ReleaseWatched[],
  events: readonly EventWatched[],
): { due: boolean; said: string | null } {
  const seen = watchOne(
    condition,
    new Map(releases.map((r) => [r.version, r])),
    new Map(events.map((e) => [e.what, e])),
  );
  if (!seen) return { due: false, said: null };
  if (seen.happened.length > 0) {
    return { due: true, said: `what it waited on happened: ${said(seen.happened, 'state')}` };
  }
  if (seen.watch.some((e) => !e.unread)) return { due: false, said: null };
  return {
    due: pastItsTime,
    said: `Forge cannot read what it waits on, ${said(seen.watch, 'unread')}, so no wake comes by itself`,
  };
}
