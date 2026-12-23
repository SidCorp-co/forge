
import type { MergedHead } from '@forge/contracts/landing-artifacts';
import {
  type ReleasedLine,
  readOnRelease,
  releaseHoldsIssue,
  releaseNotHoldingWhy,
} from '@forge/contracts/released-line';
import type { RequirementVerdictIdentity } from '@forge/contracts/requirements';
import {
  landedCommitOf,
  type StorefrontDraftPart,
  storefrontDraftsPhrase,
} from '@forge/contracts/verdict-identity';
import { type Carriage, carriedToLanding } from '../issues/index.js';

export type { ReleasedLine } from '@forge/contracts/released-line';

export type CoverageIdentity =
  | { kind: 'commit'; sha: string }
  | { kind: 'commit_unresolved'; sha: string }
  | { kind: 'runtime'; ref: string }
  | { kind: 'release'; version: string }
  | { kind: 'design'; workflow: string; revision: number; pinned: number | null }
  | { kind: 'contract'; ref: string; version: string; pinned: string | null }
  | { kind: 'storefront_draft'; drafts: readonly StorefrontDraftPart[]; environment: string };

export interface LiveBuildHolds {
  sha: string | null;
  holds: ReadonlyMap<string, boolean>;
  runtimes: ReadonlyMap<string, string | null>;
  unanswered: ReadonlyMap<string, string>;
  rechecking?: ReadonlyMap<string, string>;
  landed?: ReadonlyMap<string, LandedHolds>;
  promoted?: boolean;
  byRecord?: boolean;
  judgedOn?: string | null;
  recordedLandings?: RecordedLandings;
  released?: ReleasedLine;
  landings?: ReadonlyMap<string, LandedHolds>;
  foreign?: ReadonlyMap<string, LiveBuildHolds | null>;
}

export function holdsFor(live: LiveBuildHolds | null, issueId: string): LiveBuildHolds | null {
  const key = issueId.toLowerCase();
  return live?.foreign?.has(key) ? (live.foreign.get(key) ?? null) : live;
}

/** On a promotion project with no release recorded yet, null: a commit judged at the landing counts there and a release cannot. */
export function askedOnRelease(live: LiveBuildHolds | null | undefined): ReleasedLine | null {
  const line = live?.released;
  if (!line) return null;
  return line.live || !live?.landed || live.byRecord ? line : null;
}

export function countsAtOf(
  r: Resolved | null,
  live: LiveBuildHolds | null,
): { countsAt?: RequirementVerdictIdentity | null } {
  if (!r || r.notCounted === null || r.awaitsAncestry) return {};
  const line = askedOnRelease(live);
  if (line) return { countsAt: line.live ? { kind: 'release', version: line.live.version } : null };
  const sha = live?.landed && !live.promoted ? null : (live?.sha ?? null);
  return { countsAt: sha ? { kind: 'commit', sha } : null };
}

export interface RecordedLanding {
  issueKey: string;
  sha: string;
  at: Date;
  target: string | null;
}

export interface RecordedLandings {
  named: ReadonlyMap<string, RecordedLanding>;
  issues: ReadonlyMap<string, RecordedLanding | null>;
}

export interface LandedHolds {
  sha: string | null;
  why: string | null;
  head?: MergedHead | null;
  holders?: ReadonlyMap<string, boolean | { unread: string }>;
  descent?: ReadonlyMap<string, Carriage>;
}

export const short = (sha: string) => sha.slice(0, 12);

function identityValue(identity: CoverageIdentity): string {
  switch (identity.kind) {
    case 'commit':
    case 'commit_unresolved':
      return identity.sha;
    case 'runtime':
      return identity.ref;
    case 'release':
      return identity.version;
    case 'design':
      return `${identity.workflow} rev ${identity.revision}`;
    case 'contract':
      return `${identity.ref}@${identity.version}`;
    case 'storefront_draft':
      return `${storefrontDraftsPhrase(identity.drafts)} on ${identity.environment}`;
  }
}

export function identityWords(identity: CoverageIdentity | null): string | null {
  if (!identity) return null;
  switch (identity.kind) {
    case 'commit':
      return `commit ${short(identity.sha)}`;
    case 'commit_unresolved':
      return `abbreviated commit ${identity.sha}`;
    case 'runtime':
      return `runtime ${short(identity.ref)}`;
    case 'release':
      return `release ${identity.version}`;
    case 'design':
      return `design ${identity.workflow} rev ${identity.revision}`;
    case 'contract':
      return `contract ${identity.ref}@${identity.version}`;
    case 'storefront_draft':
      return `storefront draft ${storefrontDraftsPhrase(identity.drafts)} on ${identity.environment}`;
  }
}

export interface Resolved {
  commit: string | null;
  inLiveBuild: boolean | null;
  notCounted: string | null;
  countedAs?: string;
  /** Not refused: the served-ancestry pass has not read the pair, so its hold is unknown. */
  awaitsAncestry?: true;
  rechecking?: string;
}

export const marksOf = (
  r: Resolved | null | undefined,
): Pick<Resolved, 'awaitsAncestry' | 'rechecking'> => ({
  ...(r?.notCounted && r.awaitsAncestry ? { awaitsAncestry: true as const } : {}),
  ...(r?.rechecking ? { rechecking: r.rechecking } : {}),
});

// Kernel input: every identity resolves to something a rule checks or does not count, saying why; an unread hold reads as unchecked, never as passing (`VISION: state-never-lies`).
export function atLiveCommit(
  commit: string,
  judged: string,
  live: LiveBuildHolds | null,
): Resolved {
  const key = commit.toLowerCase();
  const inLiveBuild = live?.holds.get(key) ?? null;
  const build = `the live build${live?.sha ? ` (${short(live.sha)})` : ''}`;
  if (inLiveBuild === true) {
    const rechecking = live?.rechecking?.get(key);
    return { commit, inLiveBuild, notCounted: null, ...(rechecking ? { rechecking } : {}) };
  }
  if (inLiveBuild === false) {
    return {
      commit,
      inLiveBuild,
      notCounted: `judged at ${judged}, which ${build} does not hold`,
    };
  }
  const why = live ? (live.unanswered.get(key) ?? 'unanswered') : 'the live build was not read';
  return {
    commit,
    inLiveBuild,
    notCounted: `judged at ${judged}; ${build} unchecked: ${why}`,
    ...(live?.sha && live.unanswered.has(key) ? { awaitsAncestry: true as const } : {}),
  };
}

export function resolve(
  identity: CoverageIdentity | null,
  live: LiveBuildHolds | null,
  issueId: string,
  covers: readonly string[] | null = null,
): Resolved {
  const atCommit = (commit: string, judged: string) => atLiveCommit(commit, judged, live);
  const none = (why: string): Resolved => ({ commit: null, inLiveBuild: null, notCounted: why });
  if (!identity) return none('it names nothing it was judged against');
  if (identity.kind === 'release') return atRelease(identity.version, live?.released);
  const landed = live?.landed;
  if (landed) {
    const named = landedCommitOf(identity.kind, identityValue(identity), live?.judgedOn ?? null);
    if ('why' in named) return none(named.why);
    return atLanding(named.sha, landed.get(issueId.toLowerCase()) ?? null, covers);
  }
  const orLanded = (r: Resolved, commit: string) =>
    orAtLanding(r, commit, live?.landings, issueId, covers);
  switch (identity.kind) {
    case 'commit':
      return orLanded(atCommit(identity.sha, `commit ${short(identity.sha)}`), identity.sha);
    case 'runtime': {
      const ref = identity.ref.toLowerCase();
      const served = live?.runtimes.get(ref);
      if (served)
        return orLanded(
          atCommit(served, `runtime ${short(ref)}, which served commit ${short(served)}`),
          served,
        );
      return none(
        served === null
          ? `runtime ${short(ref)} names no build`
          : `runtime ${short(ref)} could not be resolved to the build it served`,
      );
    }
    case 'design':
      if (identity.pinned === identity.revision)
        return { commit: null, inLiveBuild: null, notCounted: null };
      return none(
        identity.pinned === null
          ? `design ${identity.workflow} rev ${identity.revision} is not pinned`
          : `design ${identity.workflow} rev ${identity.revision}, but the baseline pins rev ${identity.pinned}`,
      );
    case 'contract':
      if (identity.pinned === identity.version)
        return { commit: null, inLiveBuild: null, notCounted: null };
      return none(
        identity.pinned === null
          ? `judged against contract ${identity.ref}@${identity.version}, which the requirement's latest baseline does not pin`
          : `judged against contract ${identity.ref}@${identity.version}, and the requirement's latest baseline pins ${identity.pinned}`,
      );
    case 'storefront_draft':
      return none(`judged on a storefront draft in ${identity.environment}, not the live build`);
    case 'commit_unresolved':
      return none(`judged at abbreviated commit ${identity.sha}, never resolved`);
  }
}

// Where the live build does not hold a verdict it counts at its issue's landing: a component deployed outside the release is judged on a build that carries the work.
function orAtLanding(
  live: Resolved,
  commit: string,
  landings: ReadonlyMap<string, LandedHolds> | undefined,
  issueId: string,
  covers: readonly string[] | null,
): Resolved {
  if (live.notCounted === null || !landings) return live;
  const landed = landings.get(issueId.toLowerCase()) ?? null;
  const at = atLanding(commit, landed, covers);
  if (at.notCounted === null) {
    return {
      ...at,
      countedAs: at.countedAs ?? `judged at commit ${short(commit)}, its issue's landing`,
    };
  }
  const instead = landed?.sha
    ? `: judge it again on the live build or at ${short(landed.sha)}`
    : '';
  return {
    ...live,
    notCounted: `${live.notCounted}; nor does it count at its issue's landing: ${at.notCounted}${instead}`,
  };
}

// A head whose tree differs or was not read, and a commit not holding the landing, judged another build; one whose hold was not read is unchecked, never passing.
function atLanding(
  commit: string,
  landed: LandedHolds | null,
  covers: readonly string[] | null,
): Resolved {
  const judged = `judged at commit ${short(commit)}`;
  if (!landed) {
    return {
      commit,
      inLiveBuild: null,
      notCounted: `${judged}, and its issue's landing was not read`,
    };
  }
  if (landed.sha === null) {
    return { commit, inLiveBuild: null, notCounted: `${judged}, and ${landed.why}` };
  }
  if (commit.toLowerCase() === landed.sha) return { commit, inLiveBuild: true, notCounted: null };
  const head = landed.head;
  if (head && head.sha.toLowerCase() === commit.toLowerCase()) {
    const merged = `the head of the request that landed as ${short(landed.sha)}`;
    if (head.treeIdentical === true) {
      return {
        commit,
        inLiveBuild: true,
        notCounted: null,
        countedAs: `${judged}, tree-identical to landing ${short(landed.sha)}`,
      };
    }
    return {
      commit,
      inLiveBuild: false,
      notCounted:
        head.treeIdentical === false
          ? `${judged}, ${merged}; its tree differs from the landing's`
          : `${judged}, ${merged}; its tree was not read (${head.why ?? 'unknown'})`,
    };
  }
  const away = `${judged}, not at its issue's landing ${short(landed.sha)}`;
  const descends = landed.descent?.get(commit.toLowerCase());
  const carried = carriedToLanding(landed.sha, commit.toLowerCase(), covers, descends);
  if (carried?.kind === 'carried') {
    return {
      commit,
      inLiveBuild: true,
      notCounted: null,
      countedAs: `${judged}, ${carried.words}`,
    };
  }
  const held = landed.holders?.get(commit.toLowerCase());
  if (held === true) {
    return {
      commit,
      inLiveBuild: true,
      notCounted: null,
      countedAs: `${judged}, which holds landing ${short(landed.sha)}`,
    };
  }
  if (carried && (carried.kind === 'refused' || held === undefined || held === false)) {
    // another build where the landing does not descend from it; else what it covers changed or went unread
    const another = carried.kind === 'refused' && descends?.kind !== 'descends';
    return { commit, inLiveBuild: another ? false : null, notCounted: carried.why };
  }
  if (held === false) {
    return {
      commit,
      inLiveBuild: false,
      notCounted: `${away}, nor at a build holding it`,
    };
  }
  if (held !== undefined) {
    return {
      commit,
      inLiveBuild: null,
      notCounted: `${away}, and no record of Forge's says it holds that landing: ${held.unread}${
        descends?.kind === 'unread'
          ? `; nor was it read that \`${short(landed.sha)}\` descends from it: ${descends.why}`
          : ''
      }`,
    };
  }
  return {
    commit,
    inLiveBuild: false,
    notCounted: `${away}: judge it again at ${short(landed.sha)}`,
  };
}

export function atRecordedLanding(
  commit: string,
  traced: readonly string[],
  recorded: RecordedLandings | undefined,
): Resolved {
  const judged = `judged at commit ${short(commit)}`;
  const refused = (why: string): Resolved => ({
    commit,
    inLiveBuild: null,
    notCounted: `${judged}, ${why}`,
  });
  if (!recorded) return refused('and no landing Forge recorded was read to place it');
  const at = recorded.named.get(commit.toLowerCase());
  if (!at) {
    return refused('which no recorded landing names, so nothing says it was served');
  }
  const where = `${at.issueKey}'s landing on \`${at.target ?? 'unrecorded branch'}\` at ${at.at.toISOString()}`;
  for (const id of traced) {
    const own = recorded.issues.get(id.toLowerCase()) ?? null;
    if (!own) return refused(`${where}, and a traced issue records no landing of its own`);
    if (own.target !== at.target) {
      return refused(
        `${where}, and ${own.issueKey} landed on \`${own.target ?? 'unrecorded branch'}\`, another branch`,
      );
    }
    if (own.at > at.at) {
      return refused(`${where}, before ${own.issueKey}'s landing at ${own.at.toISOString()}`);
    }
  }
  return { commit, inLiveBuild: null, notCounted: null };
}

export function atRelease(version: string, line: ReleasedLine | undefined): Resolved {
  return { commit: null, ...readOnRelease(version, line) };
}

/** A criterion only the running product shows counts only on a release that holds the issue, never at a build. */
export function resolveIssueVerdict(
  identity: CoverageIdentity | null,
  live: LiveBuildHolds | null,
  issueId: string,
  covers: readonly string[] | null,
  liveOnly: boolean,
): Resolved {
  const line = live?.released;
  if (line && identity?.kind === 'release') {
    const read = atRelease(identity.version, line);
    if (read.notCounted !== null || releaseHoldsIssue(line, identity.version, issueId) !== false) {
      return read;
    }
    return {
      commit: null,
      inLiveBuild: false,
      notCounted: releaseNotHoldingWhy(line, identity.version, issueId),
    };
  }
  if (line && liveOnly && identity) {
    const r = resolve(identity, live, issueId, covers);
    return {
      ...r,
      inLiveBuild: r.commit === null ? r.inLiveBuild : false,
      notCounted: 'only the running product shows it; judged at a build',
    };
  }
  return resolve(identity, live, issueId, covers);
}
