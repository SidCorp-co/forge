// Which version an attempt wears, and which release an attempt belongs to (ADR 0011). Pure: the
// runs come in already read, so the cut, the blocker check, the draft and the read model all ask
// the same rule and none of them keeps its own copy.
//
// A RELEASE is one roster carried through its attempts. Attempt N+1 re-cuts attempt N when its
// roster is the same SET of issues and attempt N ended without shipping; anything added or dropped
// makes it a new release, with a new version. A re-cut wears the version its predecessor wore unless
// something outside Forge already carries that version or an attempt has since claimed a higher one,
// and an ended attempt that never said what left its box makes the rule undecidable, which is refused
// by name rather than guessed.

import type {
  ReleaseBump,
  ReleaseVersionCarrier,
  ReleaseVersionCarrierKind,
  ReleaseVersionChoice,
  ReleaseVersionDecision,
} from '@forge/contracts/releases';
import { RELEASE_VERSION_CARRIER_KINDS } from '@forge/contracts/releases';
import { RELEASE_RECORD_SOURCE } from '../pipeline/index.js';
import { readAbortStamp } from './abort-stamp.js';
import { forgeTagCarrier } from './release-tag-record.js';
import {
  compareReleaseVersions,
  formatReleaseVersion,
  isStorableReleaseVersion,
  nextReleaseVersion,
  type PrereleaseLine,
  parseReleaseVersion,
  type ReleaseVersion,
} from './version.js';

export { RELEASE_RECORD_SOURCE };

/** One versioned release run as the rule reads it: a release batch's, or a recorded release's. */
export interface LineageRun {
  id: string;
  version: string;
  startedAt: Date;
  status: string;
  /** Its ship stamp; a version that shipped is its release's for good. */
  releasedAt: Date | null;
  /** When the run ended, where it has. */
  endedAt: Date | null;
  /** The roster it was cut with (`metadata.issueIds`). */
  roster: readonly string[];
  /** A release job of it was ever taken by a box (dispatched, or held by a master). */
  reachedBox: boolean;
  /** It has a release job at all; an ended run with none was refused at the door, never attempted. */
  hasJob: boolean;
  metadata: Record<string, unknown>;
}

export type CarrierReading =
  | { kind: 'none' }
  | { kind: 'carried'; carriers: ReleaseVersionCarrier[] }
  | { kind: 'unknown' };

// The two statuses `pipeline_runs_release_version_uq` leaves out: a row in either no longer holds its number.
const ENDED = new Set(['cancelled', 'failed']);

const shipped = (r: Pick<LineageRun, 'releasedAt'>) => r.releasedAt !== null;

export const isEnded = (r: Pick<LineageRun, 'status' | 'releasedAt'>) =>
  shipped(r) || ENDED.has(r.status);

const endedUnshipped = (r: LineageRun) => !shipped(r) && isEnded(r);

/**
 * An ended run with no release job was refused before it was attempted: it claims no number. A run
 * that SHIPPED claims its number for good whether or not a job ever ran it: a change-request release
 * the master merged by hand and a recorded landing have none (catalog-api 0.1.0, run 6c91e938,
 * 2026-10-26, shipped and read as never attempted, so the next draft read 0.1.0 again). A recorded
 * release is never refused at the door: it is opened only once its evidence was read, and one that
 * ended `failed` closed some issues under its number before one would not close. A run whose
 * version Forge tagged on the source host claims it too, shipped or not (REQ-63 BC-14): a promotion
 * release runs no job, and one aborted after its merge was tagged keeps that tag.
 */
const attempted = (r: LineageRun) =>
  r.hasJob ||
  shipped(r) ||
  !ENDED.has(r.status) ||
  r.metadata.source === RELEASE_RECORD_SOURCE ||
  forgeTagCarrier(r.metadata) !== null;

/** The roster as a set, spelled once: order and duplicates never make two rosters differ. */
export const rosterKey = (ids: readonly string[]): string => [...new Set(ids)].sort().join(',');

function isCarrierKind(v: unknown): v is ReleaseVersionCarrierKind {
  return (RELEASE_VERSION_CARRIER_KINDS as readonly unknown[]).includes(v);
}

/** The carriers a stored list names; a malformed entry is dropped from a READ, never from a write. */
export function carriersIn(list: unknown): ReleaseVersionCarrier[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((c) =>
    typeof c === 'object' && c !== null && isCarrierKind((c as { kind?: unknown }).kind)
      ? typeof (c as { name?: unknown }).name === 'string'
        ? [
            {
              kind: (c as { kind: ReleaseVersionCarrierKind }).kind,
              name: (c as { name: string }).name,
            },
          ]
        : []
      : [],
  );
}

/** The name an unnamed push reads by: the abort said `pushed:true` and named neither the tag nor the commit. */
export const UNNAMED_PUSH: ReleaseVersionCarrier = {
  kind: 'commit',
  name: 'a release commit or tag this attempt said it pushed (pushed: true), naming neither',
};

/**
 * What outside Forge carries the version an ended attempt wore. Named carriers win, and the tag Forge
 * itself put or is putting is one, whatever was declared (REQ-63 BC-14: an unshipped release keeps
 * its tag); `pushed:false` or a declaration naming none says nothing else does; an attempt no box
 * ever took did nothing outside Forge; any other silence is `unknown` — a pushed tag is invisible
 * from here.
 */
export function carriersOf(run: Pick<LineageRun, 'metadata' | 'reachedBox'>): CarrierReading {
  const abort = readAbortStamp(run.metadata);
  const declared = run.metadata.carried as { carriers?: unknown } | undefined;
  const named = carriersIn(declared?.carriers);
  if (abort?.pushed === true && named.length === 0) named.push(UNNAMED_PUSH);
  const tagged = forgeTagCarrier(run.metadata);
  if (tagged && !named.some((c) => c.kind === 'tag' && c.name === tagged.name)) named.push(tagged);
  if (named.length > 0) return { kind: 'carried', carriers: named };
  if (declared !== undefined || abort?.pushed === false) return { kind: 'none' };
  return run.reachedBox ? { kind: 'unknown' } : { kind: 'none' };
}

/** The attempt `run` re-cuts: the latest earlier run on the same roster, where that one ended unshipped. */
export function predecessorOf(
  runs: readonly LineageRun[],
  roster: readonly string[],
  before: Date | null,
  self: string | null,
): LineageRun | null {
  const key = rosterKey(roster);
  return latestEndedOf(
    runs.filter((r) => rosterKey(r.roster) === key),
    before,
    self,
  );
}

function latestEndedOf(
  runs: readonly LineageRun[],
  before: Date | null,
  self: string | null,
): LineageRun | null {
  let latest: LineageRun | null = null;
  for (const r of runs) {
    if (r.id === self || !attempted(r)) continue;
    if (before && r.startedAt.getTime() >= before.getTime()) continue;
    if (!latest || isLater(r, latest)) latest = r;
  }
  return latest && endedUnshipped(latest) ? latest : null;
}

const isLater = (a: LineageRun, b: LineageRun) =>
  a.startedAt.getTime() > b.startedAt.getTime() ||
  (a.startedAt.getTime() === b.startedAt.getTime() && a.id > b.id);

/** Which release each attempt belongs to, and each release's attempts. */
export interface Lineage {
  /** Each attempted run's release, named by the run its chain ends at. */
  headOf: Map<string, LineageRun>;
  /** Each chain head's attempts, first first. */
  attemptsOf: Map<string, LineageRun[]>;
}

/**
 * Chains each attempted run to the one it re-cut. A run has at most one successor: of two later
 * runs on its roster, the second re-cuts the first, never it. Only a run on the same roster can be
 * one's predecessor, so each run asks among those alone: asked among every run, the chaining grew
 * with the square of the project's release count, and every read of its releases paid it.
 */
export function lineageOf(runs: readonly LineageRun[]): Lineage {
  const ordered = runs.filter(attempted).sort((a, b) => (isLater(a, b) ? 1 : -1));
  const onRoster = new Map<string, LineageRun[]>();
  const sameAs = new Map<LineageRun, LineageRun[]>();
  for (const r of ordered) {
    const key = rosterKey(r.roster);
    const held = onRoster.get(key) ?? [];
    held.push(r);
    onRoster.set(key, held);
    sameAs.set(r, held);
  }
  const next = new Map<string, LineageRun>();
  const roots: LineageRun[] = [];
  for (const r of ordered) {
    const pred = latestEndedOf(sameAs.get(r) ?? [], r.startedAt, r.id);
    if (pred) next.set(pred.id, r);
    else roots.push(r);
  }
  const headOf = new Map<string, LineageRun>();
  const attemptsOf = new Map<string, LineageRun[]>();
  for (const root of roots) {
    const chain = [root];
    for (let at = next.get(root.id); at; at = next.get(at.id)) chain.push(at);
    const head = chain[chain.length - 1] as LineageRun;
    attemptsOf.set(head.id, chain);
    for (const r of chain) headOf.set(r.id, head);
  }
  return { headOf, attemptsOf };
}

export interface RosterBump {
  bump: ReleaseBump;
  why: string;
}

const UNREAD_BUMP: RosterBump = { bump: 'minor', why: 'no roster was read for a smaller step' };

export type VersionDecision =
  | { kind: 'first'; version: string; chose: ReleaseVersionChoice }
  | {
      kind: 'reused';
      version: string;
      recutOf: LineageRun;
      attempt: number;
      chose: ReleaseVersionChoice;
    }
  | {
      kind: 'bumped';
      version: string;
      chose: ReleaseVersionChoice;
      recutOf: LineageRun;
      attempt: number;
      carriers: ReleaseVersionCarrier[];
      line: string | null;
      /** A run of another release that already wears `recutOf.version`, where one does. */
      takenBy: string | null;
      /** The highest version any attempt claimed, where it is above `recutOf.version` (ISS-586). */
      overtakenBy: string | null;
    }
  | { kind: 'undecided'; version: string; recutOf: LineageRun; silent: LineageRun; attempt: number }
  | { kind: 'exhausted'; next: ReleaseVersion }
  | { kind: 'behind'; next: ReleaseVersion; highest: ReleaseVersion };

/** The highest version any attempt claimed: every cut that was attempted, shipped or not. */
export function highestClaimed(runs: readonly LineageRun[]): ReleaseVersion | null {
  let highest: ReleaseVersion | null = null;
  for (const r of runs) {
    if (!attempted(r)) continue;
    const v = parseReleaseVersion(r.version);
    if (v && (!highest || compareReleaseVersions(v, highest) > 0)) highest = v;
  }
  return highest;
}

const lineName = (line: PrereleaseLine) => `${formatReleaseVersion(line.of)}-${line.label}`;

function choiceOf(
  highest: ReleaseVersion | null,
  line: PrereleaseLine | null,
  bump: RosterBump,
): ReleaseVersionChoice {
  if (line) {
    return { step: 'line', why: `the prerelease line ${lineName(line)} numbers every cut` };
  }
  if (!highest) return { step: 'first', why: 'the first release of this project' };
  if (highest.pre) {
    return {
      step: 'core',
      why: `${formatReleaseVersion(highest)} previewed this release, so the next plain release is its own`,
    };
  }
  return { step: bump.bump, why: bump.why };
}

function freshVersion(
  runs: readonly LineageRun[],
  line: PrereleaseLine | null,
  bump: RosterBump,
):
  | { ok: true; version: string; chose: ReleaseVersionChoice }
  | { ok: false; decision: VersionDecision } {
  const highest = highestClaimed(runs);
  const next = nextReleaseVersion(highest, line, bump.bump);
  if (!isStorableReleaseVersion(next)) return { ok: false, decision: { kind: 'exhausted', next } };
  if (highest && compareReleaseVersions(next, highest) <= 0) {
    return { ok: false, decision: { kind: 'behind', next, highest } };
  }
  return { ok: true, version: formatReleaseVersion(next), chose: choiceOf(highest, line, bump) };
}

/** Whether `version` is one the declared line would hand out: its core and label, or no line and no label. */
function onLine(version: string, line: PrereleaseLine | null): boolean {
  const v = parseReleaseVersion(version);
  if (!v) return false;
  if (!line) return v.pre === undefined;
  return (
    v.pre?.label === line.label &&
    v.major === line.of.major &&
    v.minor === line.of.minor &&
    v.patch === line.of.patch
  );
}

/** `highest`, spelled, where it is above `version`: a version an attempt claimed since it was cut. */
function aboveOf(version: string, highest: ReleaseVersion | null): string | null {
  const v = parseReleaseVersion(version);
  if (!v || !highest || compareReleaseVersions(highest, v) <= 0) return null;
  return formatReleaseVersion(highest);
}

/**
 * The version a cut of `roster` wears, decided against every run the project has (the new run
 * excluded). A roster no unshipped attempt carried is a new release on a new version; a re-cut keeps
 * its predecessor's version unless any attempt that wore it is carried outside Forge, the line moved,
 * another release wears it, or an attempt has since claimed a higher one (wearing it again would move
 * the version backwards), and is undecided while any attempt that wore it never said.
 */
export function decideVersion(
  runs: readonly LineageRun[],
  roster: readonly string[],
  line: PrereleaseLine | null,
  bump: RosterBump = UNREAD_BUMP,
): VersionDecision {
  const pred = predecessorOf(runs, roster, null, null);
  if (!pred) {
    const fresh = freshVersion(runs, line, bump);
    return fresh.ok
      ? { kind: 'first', version: fresh.version, chose: fresh.chose }
      : fresh.decision;
  }
  const { headOf, attemptsOf } = lineageOf(runs);
  const chain = attemptsOf.get(headOf.get(pred.id)?.id ?? pred.id) ?? [pred];
  const attempt = chain.length + 1;
  const wearers = chain.filter((r) => r.version === pred.version);
  const carriers: ReleaseVersionCarrier[] = [];
  let silent: LineageRun | null = null;
  for (const r of wearers) {
    const reading = carriersOf(r);
    if (reading.kind === 'carried') carriers.push(...reading.carriers);
    if (reading.kind === 'unknown' && !silent) silent = r;
  }
  const moved = !onLine(pred.version, line);
  // A cut before ADR 0011 could hand an unshipped number to a different roster; that version names
  // another release now, so wearing it again would make it name two deliveries.
  const inChain = new Set(chain.map((r) => r.id));
  const taken = runs.find((r) => r.version === pred.version && !inChain.has(r.id) && attempted(r));
  const overtakenBy = aboveOf(pred.version, highestClaimed(runs));
  if (carriers.length > 0 || moved || taken || overtakenBy) {
    const fresh = freshVersion(runs, line, bump);
    if (!fresh.ok) return fresh.decision;
    return {
      kind: 'bumped',
      version: fresh.version,
      chose: fresh.chose,
      recutOf: pred,
      attempt,
      carriers,
      line: moved && line ? lineName(line) : null,
      takenBy: taken ? taken.id : null,
      overtakenBy,
    };
  }
  if (silent) return { kind: 'undecided', version: pred.version, recutOf: pred, silent, attempt };
  return {
    kind: 'reused',
    version: pred.version,
    recutOf: pred,
    attempt,
    chose: { step: 'reused', why: `a re-cut of run ${pred.id} wears its version again` },
  };
}

/** What a cut records on its run of the rule it was given: the page reads it back word for word. */
export interface VersionCutRecord {
  decided: Exclude<ReleaseVersionDecision, 'unrecorded'>;
  recutOf: string | null;
  from: string | null;
  attempt: number;
  carriers: ReleaseVersionCarrier[];
  line: string | null;
  takenBy: string | null;
  /** The higher version an attempt had claimed since `from`, which moved this cut above it. */
  overtakenBy: string | null;
  chose?: ReleaseVersionChoice;
}

export function cutRecordOf(
  d: Extract<VersionDecision, { kind: 'first' | 'reused' | 'bumped' }>,
): VersionCutRecord {
  if (d.kind === 'first') {
    return {
      decided: 'first',
      recutOf: null,
      from: null,
      attempt: 1,
      carriers: [],
      line: null,
      takenBy: null,
      overtakenBy: null,
      chose: d.chose,
    };
  }
  return {
    decided: d.kind,
    chose: d.chose,
    recutOf: d.recutOf.id,
    from: d.recutOf.version,
    attempt: d.attempt,
    carriers: d.kind === 'bumped' ? d.carriers : [],
    line: d.kind === 'bumped' ? d.line : null,
    takenBy: d.kind === 'bumped' ? d.takenBy : null,
    overtakenBy: d.kind === 'bumped' ? d.overtakenBy : null,
  };
}
