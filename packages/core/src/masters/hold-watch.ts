import { lastFinishedPassStart } from './last-pass.js';
import {
  type EventWatched,
  type HeldEventKind,
  type HeldEvents,
  type IssueHold,
  type MastersPorts,
  mastersPorts,
  type ReleaseActHeld,
  type ReleaseActOwed,
  type ReleaseWatched,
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
  // FB-1628: `set in <environment>` keeps the environment on the ref, so another environment's value is not it
  variable: refs(/\bvariable\s+([A-Z][A-Z0-9_]+)\b(?:\s+set\s+in\s+([a-z][a-z0-9_-]*))?/g, (m) =>
    m[2] ? `${m[1]} in ${m[2]}` : (m[1] ?? ''),
  ),
  secret: refs(/\bsecret\s+([a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62})\b/g, (m) => m[1] ?? ''),
  merge: refs(/\b(?:merge|pull|change)\s+request\s+[!#]?(\d+)\b/gi, (m) => m[1] ?? ''),
  branch: refs(
    /(?:\bbranch\s+)?([A-Za-z0-9][\w./-]*)\s+moves\s+from\s+([0-9a-f]{7,40})\b/gi,
    (m) => `${m[1]}@${(m[2] ?? '').toLowerCase()}`,
  ),
  issue: refs(
    /\bissue\s+([A-Za-z][A-Za-z0-9]{1,5}-\d{1,10})\s+(closed|live|released)\b/gi,
    (m) => `${(m[1] ?? '').toUpperCase()} ${m[2]?.toLowerCase() === 'closed' ? 'closed' : 'live'}`,
  ),
};
const KINDS = Object.keys(EVENT) as HeldEventKind[];
const noEvents = (): HeldEvents => ({
  question: [],
  case: [],
  variable: [],
  secret: [],
  merge: [],
  branch: [],
  issue: [],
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
type Watching = { watch: EventWatched[]; happened: EventWatched[] } | null;
export function watchOne(
  condition: string | null,
  byVersion: ReadonlyMap<string, ReleaseWatched>,
  byWhat: ReadonlyMap<string, EventWatched>,
  own: string | null = null,
): Watching {
  const versions = versionsNamed(condition).filter((v) => v !== own);
  const released = versions.flatMap((v) => byVersion.get(v) ?? []);
  const named = eventsNamed(condition);
  const others = KINDS.flatMap((k) => named[k].flatMap((ref) => byWhat.get(`${k} ${ref}`) ?? []));
  if (released.length === 0 && others.length === 0) return null;
  const happened = others.filter((e) => !e.open && !e.unread);
  if (released.length > 0 && released.every((r) => !r.open)) {
    happened.push(...released.map(releaseEvent));
  }
  return { watch: [...released.map(releaseEvent), ...others], happened };
}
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
    const seen = watchOne(hold.condition, byVersion, byWhat);
    if (!seen) continue;
    if (seen.happened.length > 0) {
      heldIssues.delete(id);
      holds.delete(id);
    } else {
      holds.set(id, { ...hold, watch: seen.watch });
    }
  }
  return { ...standings, heldIssues, holds };
}

const named = (es: readonly EventWatched[]) =>
  es.map((e) => `${e.said ?? e.what} (${e.state})`).join(', ');
// FB-1661: a release act held on a condition is owed again once what it names happens, or said where Forge cannot read it
export function watchReleaseHolds(
  held: readonly ReleaseActHeld[],
  releases: readonly ReleaseWatched[],
  events: readonly EventWatched[],
): ReleaseActOwed[] {
  const byVersion = new Map(releases.map((r) => [r.version, r]));
  const byWhat = new Map(events.map((e) => [e.what, e]));
  return held.flatMap(({ condition, ...act }): ReleaseActOwed[] => {
    const seen = watchOne(condition, byVersion, byWhat, act.version);
    if (!seen) return [];
    const lift = `\`{"decision":"lift","why":"…"}\` at its standing door`;
    if (seen.happened.length > 0) {
      return [
        {
          ...act,
          act: `${act.act}; your hold on it lapsed, ${named(seen.happened)}: lift it (${lift}) and take the act`,
        },
      ];
    }
    if (seen.watch.some((e) => !e.unread)) return [];
    const unread = seen.watch.map((e) => `${e.said ?? e.what} (${e.unread})`).join(', ');
    return [
      {
        ...act,
        act: `${act.act}; Forge cannot read what your hold on it waits on, ${unread}, so no wake comes by itself: hold it to a date instead`,
      },
    ];
  });
}
type Reads = Pick<MastersPorts, 'releasesNamed' | 'eventsNamed'>;
async function readWatched(ports: Reads, projectId: string, holds: ReadonlyMap<string, IssueHold>) {
  const versions = versionsHeldOn(holds);
  const events = eventsHeldOn(holds);
  if (versions.length === 0 && !events) return null;
  const [releases, happened] = await Promise.all([
    versions.length > 0 ? ports.releasesNamed?.(projectId, versions) : [],
    events ? ports.eventsNamed?.(projectId, events, new Date()) : [],
  ]);
  return { releases: releases ?? [], events: happened ?? [] };
}
export async function watchEvents<S extends Held>(ports: Reads, projectId: string, standings: S) {
  const read = await readWatched(ports, projectId, standings.holds);
  return read ? watchHolds(standings, read.releases, read.events) : standings;
}

export async function releaseHoldsLapsed(
  ports: Reads & Pick<MastersPorts, 'releaseActsHeld'>,
  projectId: string,
): Promise<ReleaseActOwed[]> {
  const held = (await ports.releaseActsHeld?.(projectId)) ?? [];
  const asHold = (condition: string): IssueHold => ({
    ...{ decision: null, why: '', until: null, condition, by: null },
  });
  const holds = new Map(held.map((h, i): [string, IssueHold] => [`${i}`, asHold(h.condition)]));
  const read = held.length > 0 ? await readWatched(ports, projectId, holds) : null;
  return read ? watchReleaseHolds(held, read.releases, read.events) : [];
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

// ISS-2343: a condition hold on what Forge reads is waited on until that happens, never woken for by age
export async function heldOnReadableEvents(
  projectId: string,
  conditions: ReadonlyMap<string, string>,
): Promise<Set<string>> {
  if (conditions.size === 0) return new Set();
  const holds = new Map(
    [...conditions].map(([id, condition]): [string, IssueHold] => [
      id,
      { decision: null, why: '', until: null, condition, by: null },
    ]),
  );
  const watched = await watchEvents(mastersPorts(), projectId, {
    heldIssues: new Set(holds.keys()),
    holds,
  });
  return new Set(
    [...watched.heldIssues].filter((id) => {
      const hold = watched.holds.get(id);
      return hold !== undefined && waitsOnEvent({ hold });
    }),
  );
}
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
