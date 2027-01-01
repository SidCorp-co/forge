import { releaseHint } from '@forge/contracts/released-line';
import type {
  BcVerdict,
  CoverageCount,
  CoverageFile,
  CoverageIssue,
  CoverageRequirementVerdict,
  RequirementCoverage,
  RequirementVerdictFile,
} from '@forge/contracts/requirements';
import { landedCommitOf, verdictExercised } from '@forge/contracts/verdict-identity';
import type { VerifiedJudge } from '@forge/contracts/verified-rule';
import { judgesVerdict, unverifiedWhy } from '@forge/contracts/verified-rule';
import { liveAt } from './rules.js';
import {
  askedOnRelease,
  atLiveCommit,
  atRecordedLanding,
  atRelease,
  type CoverageIdentity,
  countsAtOf,
  holdsFor,
  identityWords,
  type LandedHolds,
  type LiveBuildHolds,
  marksOf,
  type Resolved,
  resolveIssueVerdict,
  short,
} from './standing-identity.js';

export type { CoverageIdentity, LandedHolds, LiveBuildHolds } from './standing-identity.js';

export interface StandingVerdict {
  verdict: CoverageIssue['verdict'];
  verdictAt: Date | null;
  note?: string | null;
  files?: readonly CoverageFile[];
  identity: CoverageIdentity | null;
  byBuilder: boolean;
  authored: boolean;
  recordedAt: Date | null;
  covers?: readonly string[] | null;
}

export interface StandingIssueCriterion extends StandingVerdict {
  issueId: string;
  n: number;
  requirementCriterionId: string;
  earlier?: readonly StandingVerdict[];
  beforeReopen?: StandingVerdict;
  liveOnly?: true;
}

export interface StandingRequirementVerdict {
  id: string;
  requirementCriterionId: string;
  verdict: CoverageRequirementVerdict['verdict'];
  verdictAt: Date;
  note: string | null;
  evidence: readonly string[];
  /** The files its evidence names which the requirement keeps (`verdict-files.ts:filesCited`). */
  files?: readonly RequirementVerdictFile[];
  commit: string | null;
  release?: string | null;
  authored: boolean;
}

interface CoverageInput {
  criteria: readonly (Pick<RequirementCoverage, 'code' | 'body' | 'title'> & {
    id: string;
    sinceRevision: number;
    retiredRevision: number | null;
  })[];
  issues: readonly (Pick<CoverageIssue, 'displayId' | 'title' | 'status' | 'tone'> & {
    id: string;
    otherProject?: CoverageIssue['otherProject'] | undefined;
  })[];
  issueCriteria: readonly StandingIssueCriterion[];
  requirementVerdicts?: readonly StandingRequirementVerdict[] | undefined;
  uncovered?: ReadonlyMap<string, string> | undefined;
  liveBuild?: LiveBuildHolds | null | undefined;
  judge: VerifiedJudge | null;
}

// Only links to the live wording count as proof; the newest judgement that counts decides, so an unjudged link masks nothing and an old fail stands only while it is the newest.
export function coverageOf(
  input: CoverageInput,
  shownRevision: number | null,
): RequirementCoverage[] {
  if (shownRevision === null) return [];
  const live = liveAt(input.criteria, shownRevision);
  const byId = new Map(input.criteria.map((c) => [c.id, c]));
  const issues = new Map(
    input.issues.filter((i) => i.status !== 'dropped').map((i) => [i.id, i] as const),
  );
  // each traced criterion under the code of the wording it traces, so it reads its own, not every issue criterion once each
  const tracedByCode = new Map<string, CoverageInput['issueCriteria'][number][]>();
  for (const traced of input.issueCriteria) {
    const code = byId.get(traced.requirementCriterionId)?.code;
    if (code === undefined) continue;
    const held = tracedByCode.get(code);
    if (held) held.push(traced);
    else tracedByCode.set(code, [traced]);
  }
  return live.map((bc) => {
    const links = (tracedByCode.get(bc.code) ?? []).flatMap((traced) => {
      const wording = byId.get(traced.requirementCriterionId);
      const issue = issues.get(traced.issueId);
      if (!wording || wording.code !== bc.code || !issue) return [];
      const build = holdsFor(input.liveBuild ?? null, traced.issueId);
      const ic = judgesOf(
        withoutUnplaced(standsAtLanding(traced, build?.landed), build),
        input.judge,
      );
      const judged = verdictExercised(ic.verdict);
      const r = withReleaseHint(
        ic.verdict === null
          ? null
          : resolveIssueVerdict(
              ic.identity,
              build,
              traced.issueId,
              ic.covers ?? null,
              // a fail is everyone's evidence, wherever it was judged
              traced.liveOnly === true && ic.verdict !== 'fail',
            ),
        ic.identity?.kind === 'commit' || ic.identity?.kind === 'runtime',
        build,
        'issue',
      );
      return [
        {
          issueId: issue.id,
          displayId: issue.displayId,
          otherProject: issue.otherProject ?? null,
          title: issue.title,
          status: issue.status,
          tone: issue.tone,
          criterion: traced.n,
          verdict: ic.verdict,
          verdictAt: ic.verdictAt?.toISOString() ?? null,
          note: ic.verdict === null ? null : (ic.note ?? null),
          files: ic.verdict === null ? [] : [...(ic.files ?? [])],
          identity: ic.verdict === null ? null : (r?.countedAs ?? identityWords(ic.identity)),
          commit: r?.commit ?? null,
          inLiveBuild: r?.inLiveBuild ?? null,
          notCounted: judged ? (r?.notCounted ?? unverifiedWhy(ic, input.judge)) : null,
          ...(judged ? marksOf(r) : {}),
          stale: wording.id !== bc.id,
        } satisfies CoverageIssue,
      ];
    });
    const verdicts = requirementVerdictsOn(bc, input, byId);
    const counts = countedOf(links, verdicts);
    const verdict = verdictOf(links, verdicts, counts);
    const why = whyOf(
      verdict,
      links,
      verdicts,
      input.liveBuild?.landed !== undefined,
      input.liveBuild?.landings !== undefined,
    );
    const uncovered = verdict === 'gap' ? (input.uncovered?.get(bc.code) ?? null) : null;
    return {
      code: bc.code,
      body: bc.body,
      title: bc.title ?? null,
      verdict,
      issues: links,
      verdicts,
      counts,
      why,
      uncoveredReason: uncovered,
    };
  });
}

// A verdict at the requirement counts only where the live build holds its commit; a project whose production names no commit it serves holds it by the release the verdict names (`atRelease`).
function requirementVerdictsOn(
  bc: { id: string; code: string },
  input: CoverageInput,
  byId: ReadonlyMap<string, { id: string; code: string }>,
): CoverageRequirementVerdict[] {
  const mine = (input.requirementVerdicts ?? [])
    .filter((v) => byId.get(v.requirementCriterionId)?.code === bc.code)
    .sort((a, b) => b.verdictAt.getTime() - a.verdictAt.getTime());
  const current = mine.filter((v) => v.requirementCriterionId === bc.id);
  const stands = judgesVerdict(
    current.map((v) => ({ ...v, byBuilder: false, recordedAt: v.verdictAt })),
    input.judge,
  );
  if (mine.length === 0) return [];
  const live = input.liveBuild ?? null;
  const dropped = new Set(input.issues.filter((i) => i.status === 'dropped').map((i) => i.id));
  const traced = [
    ...new Set(
      input.issueCriteria
        .filter(
          (t) => byId.get(t.requirementCriterionId)?.code === bc.code && !dropped.has(t.issueId),
        )
        .map((t) => t.issueId),
    ),
  ];
  return mine.map((v) => {
    const stale = v.requirementCriterionId !== bc.id;
    const judged = verdictExercised(v.verdict);
    const r: Resolved | null = !judged
      ? null
      : v.release
        ? atRelease(v.release, live?.released)
        : v.commit === null
          ? null
          : live?.landed && !live.promoted
            ? atRecordedLanding(v.commit, traced, live.recordedLandings)
            : withReleaseHint(
                atLiveCommit(v.commit, `commit ${short(v.commit)}`, live),
                true,
                live,
                'requirement',
              );
    const replaced =
      !stale && stands !== undefined && stands.id !== v.id
        ? `replaced by the newer verdict recorded at ${stands.verdictAt.toISOString()}`
        : null;
    return {
      verdictId: v.id,
      verdict: v.verdict,
      verdictAt: v.verdictAt.toISOString(),
      identity: r?.countedAs ?? requirementIdentityWords(v),
      note: v.note,
      evidence: [...v.evidence],
      files: [...(v.files ?? [])],
      commit: r?.commit ?? null,
      inLiveBuild: r?.inLiveBuild ?? null,
      notCounted: judged
        ? (replaced ??
          r?.notCounted ??
          unverifiedWhy({ ...v, byBuilder: false, recordedAt: v.verdictAt }, input.judge))
        : null,
      // a newer verdict replacing it is a reason of its own, which no ancestry read lifts
      ...(judged && replaced === null ? marksOf(r) : {}),
      ...countsAtOf(r, live),
      stale,
    };
  });
}

function requirementIdentityWords(v: StandingRequirementVerdict): string | null {
  if (v.release) return `release ${v.release}`;
  return v.commit === null ? null : `commit ${short(v.commit)}`;
}

function withReleaseHint(
  r: Resolved | null,
  atCommit: boolean,
  live: LiveBuildHolds | null,
  where: 'issue' | 'requirement',
): Resolved | null {
  const hint = atCommit ? releaseHint(askedOnRelease(live), where) : null;
  if (!r || r.notCounted === null || hint === null) return r;
  return { ...r, notCounted: `${r.notCounted}; ${hint}` };
}

// With no production environment a commit names the build exactly, so a reopen voids nothing a commit check does not: voiding it read the issue's own pass as no verdict.
function standsAtLanding(
  traced: StandingIssueCriterion,
  landed: ReadonlyMap<string, LandedHolds> | undefined,
): StandingIssueCriterion {
  const kept = traced.beforeReopen;
  if (!landed || !kept || kept.identity?.kind !== 'commit') return traced;
  return { ...traced, ...kept };
}

function unplaced(v: StandingVerdict, live: LiveBuildHolds | null): boolean {
  if (v.verdict === null || v.verdict === 'fail' || v.identity?.kind !== 'runtime') return false;
  if (live?.landed)
    return 'why' in landedCommitOf('runtime', v.identity.ref, live.judgedOn ?? null);
  return live?.runtimes.get(v.identity.ref.toLowerCase()) === null;
}

// A runtime verdict nothing places on a build never hides an older verdict that counts.
function withoutUnplaced(
  traced: StandingIssueCriterion,
  live: LiveBuildHolds | null,
): StandingIssueCriterion {
  const all = [traced, ...(traced.earlier ?? [])];
  const kept = all.filter((v) => !unplaced(v, live));
  const [head, ...rest] = kept;
  if (!head || kept.length === all.length) return traced;
  return { ...traced, ...pickVerdict(head), earlier: rest };
}

function pickVerdict(v: StandingVerdict): StandingVerdict {
  return {
    verdict: v.verdict,
    verdictAt: v.verdictAt,
    note: v.note ?? null,
    files: v.files ?? [],
    identity: v.identity,
    byBuilder: v.byBuilder,
    authored: v.authored,
    recordedAt: v.recordedAt,
    covers: v.covers ?? null,
  };
}

// A newer verdict that is not a judge's does not take a judge's older one away; a fail is everyone's, so never read past.
function judgesOf(ic: StandingIssueCriterion, judge: VerifiedJudge | null): StandingVerdict {
  return judgesVerdict<StandingVerdict>([ic, ...(ic.earlier ?? [])], judge) ?? ic;
}

export const counted = (l: {
  stale: boolean;
  verdict: CoverageIssue['verdict'];
  verdictAt: string | null;
  notCounted: string | null;
}) => !l.stale && verdictExercised(l.verdict) && l.verdictAt !== null && l.notCounted === null;

function countedOf(
  links: readonly CoverageIssue[],
  verdicts: readonly CoverageRequirementVerdict[],
): CoverageCount | null {
  const issue = links
    .filter(counted)
    .reduce<CoverageIssue | null>(
      (m, l) => (!m || (m.verdictAt as string) < (l.verdictAt as string) ? l : m),
      null,
    );
  const own = verdicts
    .filter(counted)
    .reduce<CoverageRequirementVerdict | null>(
      (m, v) => (!m || m.verdictAt < v.verdictAt ? v : m),
      null,
    );
  if (own && (!issue || (issue.verdictAt as string) < own.verdictAt)) {
    return {
      source: 'requirement',
      verdictId: own.verdictId,
      verdict: own.verdict as CoverageCount['verdict'],
      at: own.verdictAt,
      identity: own.identity as string,
      commit: own.commit,
      inLiveBuild: own.inLiveBuild,
    };
  }
  if (!issue) return null;
  return {
    source: 'issue',
    issueId: issue.issueId,
    displayId: issue.displayId,
    criterion: issue.criterion,
    verdict: issue.verdict as CoverageCount['verdict'],
    at: issue.verdictAt as string,
    identity: issue.identity as string,
    commit: issue.commit,
    inLiveBuild: issue.inLiveBuild,
  };
}

function verdictOf(
  links: readonly CoverageIssue[],
  verdicts: readonly CoverageRequirementVerdict[],
  counts: CoverageCount | null,
): BcVerdict {
  if (links.length === 0 && verdicts.length === 0) return 'gap';
  const current = [...links, ...verdicts].filter((l) => !l.stale);
  if (current.length === 0) return 'stale';
  if (counts) return counts.verdict === 'fail' ? 'failing' : 'passing';
  const otherBuild = current.some((l) => verdictExercised(l.verdict) && l.inLiveBuild === false);
  return otherBuild ? 'not_live' : 'not_judged';
}

interface Uncounted {
  label: string;
  identity: string | null;
  inLiveBuild: boolean | null;
  notCounted: string;
}

const REQUIREMENT_LABEL = "the requirement's own verdict";

function whyOf(
  verdict: BcVerdict,
  links: readonly CoverageIssue[],
  verdicts: readonly CoverageRequirementVerdict[],
  landed: boolean,
  landings = false,
): string | null {
  const keys = (ls: readonly CoverageIssue[]) =>
    [...new Set(ls.map((l) => l.displayId))].join(', ');
  if (verdict === 'stale') {
    if (links.length === 0) {
      return 'only an earlier wording was judged';
    }
    const one = new Set(links.map((l) => l.displayId)).size === 1;
    return `${keys(links)} ${one ? 'traces' : 'trace'} only an earlier wording`;
  }
  const uncounted: Uncounted[] = [
    ...links.flatMap((l) =>
      !l.stale && l.notCounted !== null
        ? [{ ...l, label: `${l.displayId} criterion ${l.criterion}`, notCounted: l.notCounted }]
        : [],
    ),
    ...verdicts.flatMap((v) =>
      !v.stale && v.notCounted !== null
        ? [{ ...v, label: REQUIREMENT_LABEL, notCounted: v.notCounted }]
        : [],
    ),
  ];
  const named = (ls: readonly Uncounted[]) =>
    ls.map((l) => `${l.label}: ${l.notCounted}`).join('; ');
  if (verdict === 'not_live') {
    const off = uncounted.filter((l) => l.inLiveBuild === false);
    const rest = uncounted.filter((l) => l.inLiveBuild !== false);
    const also = rest.length > 0 ? `; not counted either: ${named(rest)}` : '';
    const at = off.map((l) => `${l.label}: ${l.identity}`).join('; ');
    if (landed) {
      return `not judged at the landing or a build holding it (${at})${also}`;
    }
    if (landings) {
      return `not judged on the live build or at its landing: ${named(off)}${also}`;
    }
    return `not judged on the live build (${at})${also}`;
  }
  if (verdict === 'not_judged' && uncounted.length > 0) {
    return `unjudged: ${named(uncounted)}`;
  }
  return null;
}
