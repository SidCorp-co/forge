import { lastFinishedPassStart } from './last-pass.js';
import type {
  EventWatched,
  HeldEventKind,
  HeldEvents,
  IssueHold,
  MastersPorts,
  ReleaseWatched,
} from './ports.js';

const VERSION = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)/g;
export function versionsNamed(condition: string | null): string[] {
  if (!condition) return [];
  return [...new Set([...condition.matchAll(VERSION)].map((m) => m[1] ?? ''))].filter(Boolean);
}
export function versionsHeldOn(holds: ReadonlyMap<string, IssueHold>): string[] {
  const all = [...holds.values()].flatMap((h) => (h.until ? [] : versionsNamed(h.condition)));
  return [...new Set(all)];
}

const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){0,3}(?:-[0-9a-f]{12})?';
const refs = (re: RegExp, ref: (m: RegExpMatchArray) => string) => (c: string) =>
  [...c.matchAll(re)].map(ref);
const EVENT: Record<HeldEventKind, (condition: string) => string[]> = {
  question: refs(new RegExp(`\\bquestion\\s+(${ID})\\b`, 'gi'), (m) => m[1] ?? ''),
  case: refs(new RegExp(`\\bcase\\s+(${ID})\\b`, 'gi'), (m) => m[1] ?? ''),
  variable: refs(/\bvariable\s+([A-Z][A-Z0-9_]+)\b/g, (m) => m[1] ?? ''),
  merge: refs(/\b(?:merge|pull|change)\s+request\s+[!#]?(\d+)\b/gi, (m) => m[1] ?? ''),
  branch: refs(
    /(?:\bbranch\s+)?([A-Za-z0-9][\w./-]*)\s+moves\s+from\s+([0-9a-f]{7,40})\b/gi,
    (m) => `${m[1]}@${(m[2] ?? '').toLowerCase()}`,
  ),
};
const KINDS = Object.keys(EVENT) as HeldEventKind[];
const noEvents = (): HeldEvents => ({
  question: [],
  case: [],
  variable: [],
  merge: [],
  branch: [],
});

export function eventsNamed(condition: string | null): HeldEvents {
  const all = noEvents();
  if (!condition) return all;
  for (const k of KINDS) all[k] = [...new Set(EVENT[k](condition))];
  return all;
}
export function eventsHeldOn(holds: ReadonlyMap<string, IssueHold>): HeldEvents | null {
  const all = noEvents();
  for (const h of holds.values()) {
    if (h.until) continue;
    const named = eventsNamed(h.condition);
    for (const k of KINDS) all[k] = [...new Set([...all[k], ...named[k]])];
  }
  return KINDS.some((k) => all[k].length > 0) ? all : null;
}

type Held = { heldIssues: ReadonlySet<string>; holds: ReadonlyMap<string, IssueHold> };
const releaseEvent = (r: ReleaseWatched): EventWatched => ({
  what: `release ${r.version}`,
  state: r.state,
  open: r.open,
});
// FB-1536, FB-1543: a hold whose condition names events Forge sees waits on them, and lapses once one happens.
export function watchHolds<S extends Held>(
  standings: S,
  releases: readonly ReleaseWatched[],
  events: readonly EventWatched[] = [],
): S {
  const byVersion = new Map(releases.map((r) => [r.version, r]));
  const byWhat = new Map(events.map((e) => [e.what, e]));
  const heldIssues = new Set(standings.heldIssues);
  const holds = new Map(standings.holds);
  for (const [id, hold] of standings.holds) {
    if (!heldIssues.has(id) || hold.until) continue;
    const released = versionsNamed(hold.condition).flatMap((v) => byVersion.get(v) ?? []);
    const named = eventsNamed(hold.condition);
    const others = KINDS.flatMap((k) => named[k].flatMap((ref) => byWhat.get(`${k} ${ref}`) ?? []));
    if (released.length === 0 && others.length === 0) continue;
    const happened =
      others.some((e) => !e.open && !e.unread) ||
      (released.length > 0 && released.every((r) => !r.open));
    if (happened) {
      heldIssues.delete(id);
      holds.delete(id);
    } else {
      holds.set(id, { ...hold, watch: [...released.map(releaseEvent), ...others] });
    }
  }
  return { ...standings, heldIssues, holds };
}
async function watchEvents<S extends Held>(
  ports: Pick<MastersPorts, 'releasesNamed' | 'eventsNamed'>,
  projectId: string,
  standings: S,
): Promise<S> {
  const versions = versionsHeldOn(standings.holds);
  const events = eventsHeldOn(standings.holds);
  if (versions.length === 0 && !events) return standings;
  const [releases, happened] = await Promise.all([
    versions.length > 0 ? ports.releasesNamed?.(projectId, versions) : [],
    events ? ports.eventsNamed?.(projectId, events, new Date()) : [],
  ]);
  return watchHolds(standings, releases ?? [], happened ?? []);
}

export function readHolds<S extends Held>(standings: S, lastPass: Date | null): S {
  if (!lastPass) return standings;
  const holds = new Map(standings.holds);
  for (const [id, hold] of standings.holds) {
    const began = hold.heldSince ? new Date(hold.heldSince) : null;
    if (standings.heldIssues.has(id) && hold.until && began && began <= lastPass) {
      holds.set(id, { ...hold, read: true });
    }
  }
  return { ...standings, holds };
}

export async function watchedStandings(
  ports: Pick<MastersPorts, 'masterStandingsOwed' | 'releasesNamed' | 'eventsNamed'>,
  projectId: string,
) {
  const watched = await watchEvents(ports, projectId, await ports.masterStandingsOwed(projectId));
  const dated = [...watched.holds.values()].some((h) => h.until);
  return dated ? readHolds(watched, await lastFinishedPassStart(projectId)) : watched;
}
export const waitsOnEvent = (a: { hold?: IssueHold }): boolean =>
  (a.hold?.watch ?? []).some((e) => !e.unread);
export const heldQuiet = (a: { hold?: IssueHold }): boolean =>
  waitsOnEvent(a) || a.hold?.read === true;
export function watchWords(h: IssueHold): string | null {
  const read = (h.watch ?? []).filter((e) => !e.unread);
  const unread = (h.watch ?? []).filter((e) => e.unread);
  const said = [
    read.length > 0
      ? `waits on ${read.map((e) => `${e.said ?? e.what} (${e.state})`).join(', ')}: you are woken when that changes, not before`
      : null,
    // FB-1661: a wait Forge cannot read is said with why, so the master knows nothing wakes it
    unread.length > 0
      ? `Forge cannot read ${unread.map((e) => `${e.said ?? e.what} (${e.unread})`).join(', ')}, so no wake comes by itself: hold it to a date instead`
      : null,
  ].filter(Boolean);
  return said.length > 0 ? said.join('; ') : null;
}
