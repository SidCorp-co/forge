import { judgedOnOf } from '@forge/contracts/delivery-policy';
import type { JudgedBuild, JudgedBuildIssue } from '@forge/contracts/verdict-identity';
import { db } from '../db/client.js';
import { type Carriage, carriageKey, issueDisplayIds, shipsWithdrawnOf } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { productionOf, readProjectDocument } from '../project-config/index.js';
import { ANCESTRY_PAIRS_MAX, type AncestryPair, pairKey } from '../runners/index.js';
import { type AncestrySource, ancestrySourceFor } from './ancestry-source.js';
import { resolveReleaseDeclaration } from './gate.js';
import { landedJudgedBuild } from './landed-build.js';
import { type Reading, servedProductionCommit } from './provider-live.js';
import { persistedCarriage } from './served-ancestry.js';
import {
  heldBefore,
  type KeptBefore,
  keepLiveBuild,
  RECHECK_FOR_MS,
  servedBefore,
} from './served-builds.js';
import { servedOver } from './served-over.js';
import { servedOnJudgedOn } from './serving-reading.js';
import { type KeptRange, keptRangesOf } from './shipped-range.js';
import { type ShippedReleaseRun, shippedReleaseRuns } from './shipped-releases.js';
import { deploymentConfirms } from './verify.js';

const WHOLE = /^[0-9a-f]{40}$/i;

export interface JudgedBuildDeps {
  served(projectId: string): Promise<Reading<string>>;
  releases(projectId: string): Promise<ShippedReleaseRun[]>;
  ancestry(projectId: string): Promise<AncestrySource>;
  withdrawn(issueId: string): Promise<boolean>;
  landed?(issue: { id: string; projectId: string }): Promise<JudgedBuild | null>;
  testing?(projectId: string): Promise<{ name: string; served: Reading<string> } | null>;
  heldAncestry?: typeof persistedCarriage;
  servedBefore?: typeof servedBefore;
  keepServed?: typeof keepLiveBuild;
  environment?(projectId: string): Promise<string | null>;
  ranges?(runIds: readonly string[]): Promise<Map<string, KeptRange>>;
  keyOf?(issueId: string): Promise<string | null>;
}

const LIVE_DEPS: JudgedBuildDeps = {
  served: servedProductionCommit,
  releases: shippedReleaseRuns,
  ancestry: (projectId) => ancestrySourceFor(projectId),
  withdrawn: async (issueId) => (await shipsWithdrawnOf(db, [issueId])).has(issueId),
  landed: landedJudgedBuild,
  testing: servedOnJudgedOn,
  heldAncestry: persistedCarriage,
  servedBefore,
  keepServed: keepLiveBuild,
  environment: async (projectId) => {
    const held = await readProjectDocument(projectId);
    return held ? (productionOf(held.document)?.name ?? null) : null;
  },
  ranges: keptRangesOf,
  keyOf: async (issueId) => (await issueDisplayIds([issueId])).get(issueId) ?? null,
};

// Ancestry between two commits never changes, so an answer is kept for the process, bounded.
const ANSWERED = new Map<string, boolean>();
const ANSWERED_LIMIT = 5_000;

function liveCommitOf(served: string, releases: readonly ShippedReleaseRun[]): string | null {
  if (WHOLE.test(served)) return served.toLowerCase();
  const named = releases.filter((r) => deploymentConfirms(r.commit, served));
  return named.length === 1 ? (named[0] as ShippedReleaseRun).commit : null;
}

function fallback(
  issue: JudgedBuildIssue,
  shippedIn: ShippedReleaseRun | null,
  why: string,
): JudgedBuild {
  if (shippedIn) {
    return {
      sha: shippedIn.commit,
      source: 'shipped',
      version: shippedIn.version,
      basis: `release ${shippedIn.version} shipped this issue's work at this commit; ${why}`,
    };
  }
  const merged = issue.mergedCommitSha?.trim().toLowerCase() ?? '';
  if (WHOLE.test(merged)) {
    return {
      sha: merged,
      source: 'merged',
      version: null,
      basis: `this issue merged as this commit and no release Forge verified carries it yet; ${why}`,
    };
  }
  return {
    sha: null,
    source: null,
    version: null,
    basis:
      issue.mergedAt == null
        ? 'this issue has not merged, so no build carries its work yet'
        : `this issue's merge names no commit and no release Forge verified carries it; ${why}`,
  };
}

async function onTesting(
  issue: JudgedBuildIssue,
  work: string | null,
  releases: readonly ShippedReleaseRun[],
  deps: JudgedBuildDeps,
): Promise<JudgedBuild | string | null> {
  const testing = await deps.testing?.(issue.projectId);
  if (!testing) return null;
  const { name } = testing;
  const named = `this project's releases are judged on \`${name}\` (delivery.judgedOn)`;
  if (!testing.served.ok)
    return `${named}, and what it serves could not be read: ${testing.served.why}`;
  const served = testing.served.value.toLowerCase();
  if (!work)
    return `${named}, which serves \`${served}\`, and nothing says where this issue's work is`;
  const servedRelease = releases.find((r) => r.commit === liveCommitOf(served, releases));
  const holds = work === served || (servedRelease?.issueIds.includes(issue.id) ?? false);
  if (holds) {
    return {
      sha: served,
      source: 'judged-on',
      version: null,
      basis: `\`${name}\` serves \`${served}\`, which holds this issue's work \`${work}\`; ${named}, so that is the build a verdict counts on, judged there at that commit (a \`runtime\` verdict)`,
    };
  }
  return `${named}; \`${name}\` serves \`${served}\`, and no release Forge verified there holds this issue`;
}

const withWhy = (build: JudgedBuild, why: string | null): JudgedBuild =>
  why === null ? build : { ...build, basis: `${build.basis}; ${why}` };

export async function judgedBuildOf(
  issue: JudgedBuildIssue,
  deps: JudgedBuildDeps = LIVE_DEPS,
): Promise<JudgedBuild> {
  // No production probe can exist there: the landing is the build, unless the project names its judged-on environment.
  const landed = await deps.landed?.(issue);
  if (landed) {
    const { releases } = await knownWorkOf(issue, deps);
    const testing = await onTesting(issue, landed.sha?.toLowerCase() ?? null, releases, deps);
    if (testing !== null && typeof testing !== 'string') return testing;
    return withWhy(landed, testing);
  }
  // A project judged on its testing environment proves a release only by a verdict judged there, so that build is the default.
  const known = await knownWorkOf(issue, deps);
  const testing = await onTesting(issue, known.work, known.releases, deps);
  if (testing !== null && typeof testing !== 'string') return testing;
  return withWhy(await liveJudgedBuild(issue, known, deps), testing);
}

interface KnownWork {
  releases: ShippedReleaseRun[];
  shippedIn: ShippedReleaseRun | null;
  work: string | null;
  /** Whether `shippedIn` cut the issue and shipped its landing without closing it (its residue). */
  residue?: boolean;
}

/**
 * The newest shipped release that cut the issue in its roster after its newest landing and could not
 * close it: its build holds that landing though it carries nothing of it (ISS-2276 c73, 0.4.0-dev.1207).
 */
function residueCarrier(
  issue: JudgedBuildIssue,
  releases: readonly ShippedReleaseRun[],
): ShippedReleaseRun | null {
  if (issue.mergedAt == null) return null;
  const landedAt = new Date(issue.mergedAt).getTime();
  const held = releases.filter(
    (r) => r.residueIds?.includes(issue.id) && r.cutAt.getTime() >= landedAt,
  );
  return held[held.length - 1] ?? null;
}

async function knownWorkOf(issue: JudgedBuildIssue, deps: JudgedBuildDeps): Promise<KnownWork> {
  const withdrawn = await deps.withdrawn(issue.id);
  const releases = (await deps.releases(issue.projectId)).map((r) =>
    withdrawn ? { ...r, issueIds: r.issueIds.filter((id) => id !== issue.id) } : r,
  );
  const carrying = releases.filter((r) => r.issueIds.includes(issue.id));
  const carried = carrying[carrying.length - 1] ?? null;
  const residue = residueCarrier(issue, releases);
  const shippedIn =
    residue && (!carried || carried.cutAt.getTime() < residue.cutAt.getTime()) ? residue : carried;
  const merged = issue.mergedCommitSha?.trim().toLowerCase() ?? '';
  return {
    releases,
    shippedIn,
    work: shippedIn?.commit ?? (WHOLE.test(merged) ? merged : null),
    residue: shippedIn !== null && shippedIn === residue,
  };
}

async function liveJudgedBuild(
  issue: JudgedBuildIssue,
  { releases, shippedIn, work, residue }: KnownWork,
  deps: JudgedBuildDeps,
): Promise<JudgedBuild> {
  const served = await deps.served(issue.projectId);
  if (!served.ok) {
    return fallback(issue, shippedIn, `the live build could not be read: ${served.why}`);
  }
  // Named as the project's document names it: forge-dev's production tier is `dev`, and a judge told "production" was told of an environment it lacks.
  const environment = (await deps.environment?.(issue.projectId)) ?? 'production';
  const where = environment === 'production' ? 'production' : `\`${environment}\``;
  const live = liveCommitOf(served.value, releases);
  if (!live) {
    return fallback(
      issue,
      shippedIn,
      `${where} answers \`${served.value}\`, which names no single release Forge verified`,
    );
  }
  const liveRelease = releases.find((r) => r.commit === live) ?? null;
  const isLive = (basis: string): JudgedBuild => ({
    sha: live,
    source: 'live',
    version: liveRelease?.version ?? null,
    basis,
  });
  if (liveRelease?.issueIds.includes(issue.id)) {
    return isLive(`${where} serves release ${liveRelease.version}, which shipped this issue`);
  }
  if (!work) return fallback(issue, null, `${where} serves \`${live}\``);
  if (work === live && residue && shippedIn) {
    return isLive(
      `${where} serves release ${shippedIn.version}, which cut this issue after its landing and shipped that landing, though it could not close the issue`,
    );
  }
  if (work === live) return isLive(`${where} serves the commit this issue shipped at`);
  const built = fallback(
    issue,
    shippedIn,
    `${where} serves \`${live}\`, and no release Forge verified there holds this issue`,
  );
  if (!built.sha) return built;
  const over = await servedOver(issue, built.sha, live, releases, environment, deps);
  return { ...built, basis: `${built.basis}; ${over.why}`, served: over };
}

export async function unobservedBuildOf(issue: {
  id: string;
  projectId: string;
}): Promise<JudgedBuild | null> {
  const declared = await resolveReleaseDeclaration(issue.projectId);
  if (declared?.kind !== 'no-release' && declared?.kind !== 'change-requests') return null;
  const held = await readProjectDocument(issue.projectId);
  if (judgedOnOf(held?.document.delivery) !== null) return null;
  return (
    (await landedJudgedBuild(issue)) ?? {
      sha: null,
      source: null,
      version: null,
      basis: 'this project names no working branch its landing is read on',
    }
  );
}

export async function liveBuildHolds(
  projectId: string,
  asked: { commits: readonly string[]; runtimes?: readonly string[] },
  deps: JudgedBuildDeps = LIVE_DEPS,
): Promise<{
  sha: string | null;
  holds: Map<string, boolean>;
  runtimes: Map<string, string | null>;
  unanswered: Map<string, string>;
  rechecking?: Map<string, string>;
} | null> {
  const clean = (xs: readonly string[]) => [
    ...new Set(xs.map((c) => c.trim().toLowerCase()).filter((c) => c !== '')),
  ];
  const refs = clean(asked.runtimes ?? []);
  const runtimes = new Map<string, string | null>();
  if (refs.length > 0) {
    const releases = await deps.releases(projectId);
    for (const ref of refs) runtimes.set(ref, liveCommitOf(ref, releases));
  }
  const commits = clean([
    ...asked.commits,
    ...[...runtimes.values()].filter((c): c is string => c !== null),
  ]);
  if (commits.length === 0 && refs.length === 0) return null;
  const holds = new Map<string, boolean>();
  const unanswered = new Map<string, string>();
  if (commits.length === 0) return { sha: null, holds, runtimes, unanswered };
  const live = await liveCommitFor(projectId, deps);
  if ('unread' in live) {
    for (const commit of commits) unanswered.set(commit, live.unread);
    return { sha: null, holds, runtimes, unanswered };
  }
  // Kept where first read, not only by the pass, so a build served between two passes is still the one before the next.
  if (!live.unreadNow) deps.keepServed?.(projectId, live.sha);
  const releases = await deps.releases(projectId);
  const liveRun = releases.find((r) => r.commit === live.sha) ?? null;
  const unplaced: string[] = [];
  for (const commit of commits) {
    if (commit.length >= 7 && live.sha.startsWith(commit)) {
      holds.set(commit, true);
      continue;
    }
    // Releases are cut in sequence on one line, so one cut no later than the live release is in it.
    const run = releases.find((r) => r.commit === commit);
    if (run && liveRun) holds.set(commit, run.cutAt.getTime() <= liveRun.cutAt.getTime());
    else unplaced.push(commit);
  }
  const [held, before] = await Promise.all([
    deps.heldAncestry
      ? deps.heldAncestry(projectId, unplaced, [live.sha])
      : new Map<string, Carriage>(),
    deps.servedBefore && unplaced.length > 0
      ? heldBefore(projectId, live.sha, unplaced, releases, deps.servedBefore)
      : new Map<string, KeptBefore>(),
  ]);
  const open: string[] = [];
  for (const commit of unplaced) {
    const answer = held.get(carriageKey(commit, live.sha));
    if (answer?.kind === 'descends') holds.set(commit, true);
    else if (answer?.kind === 'differs') holds.set(commit, false);
    else open.push(commit);
  }
  const rechecking = new Map<string, string>();
  for (const commit of open) {
    const kept = before.get(commit);
    if (kept === true) holds.set(commit, true);
    else if (typeof kept === 'object') {
      holds.set(commit, true);
      rechecking.set(commit, kept.rechecking);
    } else
      unanswered.set(
        commit,
        typeof kept === 'string'
          ? kept
          : `no release Forge verified, and no answer the source host gave Forge, shows whether the live build \`${live.sha}\` holds it`,
      );
  }
  // Production unreadable just now (a rolling deploy): the last read is kept, marked re-checked, never dropped to not judged.
  for (const [commit, held] of holds) {
    if (live.unreadNow && held && !rechecking.has(commit))
      rechecking.set(
        commit,
        `${live.unreadNow}; \`${live.sha}\`, read before it, holds it, and that answer is being re-checked`,
      );
  }
  return {
    sha: live.sha,
    holds,
    runtimes,
    unanswered,
    ...(rechecking.size > 0 ? { rechecking } : {}),
  };
}

const LIVE_FOR_MS = 30_000;
const LIVE_READ = new Map<string, { at: number; sha: string }>();
// A read failing within RECHECK_FOR_MS of the last answer (a container restarting) is answered from it, re-checked.
const LAST_READ = new WeakMap<JudgedBuildDeps, Map<string, { at: number; sha: string }>>();

async function liveCommitFor(
  projectId: string,
  deps: JudgedBuildDeps,
): Promise<{ sha: string; unreadNow?: string } | { unread: string }> {
  const held = deps === LIVE_DEPS ? LIVE_READ.get(projectId) : undefined;
  if (held && Date.now() - held.at < LIVE_FOR_MS) return { sha: held.sha };
  const served = await deps.served(projectId);
  const live = served.ok ? liveCommitOf(served.value, await deps.releases(projectId)) : null;
  if (!live) {
    const unread = served.ok
      ? `production answers \`${served.value}\`, which names no single release Forge verified`
      : `the live build could not be read: ${served.why}`;
    const last = LAST_READ.get(deps)?.get(projectId);
    return last && Date.now() - last.at < RECHECK_FOR_MS
      ? { sha: last.sha, unreadNow: unread }
      : { unread };
  }
  if (deps === LIVE_DEPS) LIVE_READ.set(projectId, { at: Date.now(), sha: live });
  const reads = LAST_READ.get(deps) ?? new Map<string, { at: number; sha: string }>();
  reads.set(projectId, { at: Date.now(), sha: live });
  LAST_READ.set(deps, reads);
  return { sha: live };
}

async function askAncestry(
  projectId: string,
  pairs: readonly AncestryPair[],
  deps: Pick<JudgedBuildDeps, 'ancestry'>,
): Promise<Map<string, string>> {
  const why = new Map<string, string>();
  const all = (reason: string, from = 0) => {
    for (const p of pairs.slice(from)) if (!why.has(pairKey(p))) why.set(pairKey(p), reason);
  };
  let at = 0;
  try {
    const source = await deps.ancestry(projectId);
    if (source.kind === 'none') {
      all(`no ancestry reader can be asked: ${source.why}`);
      return why;
    }
    for (; at < pairs.length; at += ANCESTRY_PAIRS_MAX) {
      const answers = await source.reader.ask(pairs.slice(at, at + ANCESTRY_PAIRS_MAX));
      if (!(answers instanceof Map)) {
        all(`the ancestry reader did not answer: ${answers.silent}`, at);
        return why;
      }
      for (const [key, answer] of answers) {
        if (typeof answer !== 'boolean') {
          why.set(key, `the ancestry reader could not answer: ${answer.unread}`);
          continue;
        }
        if (ANSWERED.size >= ANSWERED_LIMIT) ANSWERED.clear();
        ANSWERED.set(key, answer);
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(
      { projectId, err: message },
      'live build ancestry unread: verdict commits it was asked about do not count',
    );
    all(`the ancestry reader failed: ${message}`, at);
  }
  return why;
}

export async function ancestryOf(
  projectId: string,
  pairs: readonly AncestryPair[],
  deps: Pick<JudgedBuildDeps, 'ancestry'> = LIVE_DEPS,
): Promise<Map<string, boolean | { unread: string }>> {
  const out = new Map<string, boolean | { unread: string }>();
  const open: AncestryPair[] = [];
  for (const raw of pairs) {
    const pair = { commit: raw.commit.toLowerCase(), release: raw.release.toLowerCase() };
    const held = pair.commit === pair.release ? true : ANSWERED.get(pairKey(pair));
    if (held !== undefined) out.set(pairKey(raw), held);
    else if (!open.some((p) => pairKey(p) === pairKey(pair))) open.push(pair);
  }
  const why = open.length > 0 ? await askAncestry(projectId, open, deps) : new Map();
  for (const raw of pairs) {
    if (out.has(pairKey(raw))) continue;
    const pair = { commit: raw.commit.toLowerCase(), release: raw.release.toLowerCase() };
    const answer = ANSWERED.get(pairKey(pair));
    out.set(
      pairKey(raw),
      answer ?? { unread: why.get(pairKey(pair)) ?? 'the ancestry reader gave no answer' },
    );
  }
  return out;
}
