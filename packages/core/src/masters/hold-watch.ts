import type { IssueHold, ReleaseWatched } from './ports.js';

const VERSION = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)/g;
export function versionsNamed(condition: string | null): string[] {
  if (!condition) return [];
  return [...new Set([...condition.matchAll(VERSION)].map((m) => m[1] ?? ''))].filter(Boolean);
}
export function versionsHeldOn(holds: ReadonlyMap<string, IssueHold>): string[] {
  const all = [...holds.values()].flatMap((h) => (h.until ? [] : versionsNamed(h.condition)));
  return [...new Set(all)];
}

type Held = { heldIssues: ReadonlySet<string>; holds: ReadonlyMap<string, IssueHold> };
// FB-1536: a hold whose condition names a release by version waits on it, and lapses once every one named has settled.
export function watchHolds<S extends Held>(standings: S, releases: readonly ReleaseWatched[]): S {
  const byVersion = new Map(releases.map((r) => [r.version, r]));
  const heldIssues = new Set(standings.heldIssues);
  const holds = new Map(standings.holds);
  for (const [id, hold] of standings.holds) {
    if (!heldIssues.has(id) || hold.until) continue;
    const named = versionsNamed(hold.condition).flatMap((v) => byVersion.get(v) ?? []);
    if (named.length === 0) continue;
    const open = named.filter((r) => r.open);
    if (open.length === 0) {
      heldIssues.delete(id);
      holds.delete(id);
    } else {
      holds.set(id, { ...hold, watch: open });
    }
  }
  return { ...standings, heldIssues, holds };
}
export const waitsOnEvent = (a: { hold?: IssueHold }): boolean =>
  !!a.hold && (a.hold.until !== null || (a.hold.watch?.length ?? 0) > 0);
export function watchWords(h: IssueHold): string | null {
  if (h.watch && h.watch.length > 0) {
    const named = h.watch.map((r) => `${r.version} (${r.state})`).join(', ');
    return `waits on release ${named}: you are woken when it settles, not before`;
  }
  return h.until ? 'lapses by itself on that date: you are woken then, not before' : null;
}
