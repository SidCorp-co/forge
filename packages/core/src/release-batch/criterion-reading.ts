// A carried criterion as its release weighs it: the one weighing every count of a release's proof
// reads (ISS-1001). The release record's header and list bar sum these (`release-read-views.ts`),
// and its page lists these (`release-page/claims.ts:claimsOf`), so no count is weighed twice.

import { countedForClass, unjudgedOnReleaseWhy } from '@forge/contracts/release-page';
import { versionsCountedOn } from '@forge/contracts/released-line';
import type { ReleaseCriterionView } from '@forge/contracts/releases';
import {
  commitIdentityPhrase,
  criterionStandingOf,
  identityPhraseOf,
} from '@forge/contracts/verdict-identity';
import { countedUnderCutover, unverifiedWhy, verifiedOf } from '@forge/contracts/verified-rule';
import {
  type CriterionWithVerdict,
  carriageKey,
  carriedToLanding,
  type LatestVerdict,
} from '../issues/index.js';
import { voidedStillRead } from './judged-before-reopen.js';
import type { CarriedVerdict, IssueFact, ReleaseProof } from './release-facts.js';

export type LatestReading = Parameters<typeof identityPhraseOf>[0] &
  Pick<LatestVerdict, 'reason' | 'createdAt' | 'authorAgency'>;

export function headsOf(p: {
  commit: string | null;
  approvals: readonly { evidence: { commit?: string | null } }[];
  attempts: readonly { commit: string | null }[];
  mergeSteps?: readonly { headSha: string }[] | null | undefined;
  tag?: { commit: string | null } | null;
}): Set<string> {
  // the owed tag's commit is the head its range reported, past the build approval was asked at
  const heads = [
    p.commit,
    p.tag?.commit,
    ...p.approvals.map((a) => a.evidence.commit),
    ...p.attempts.map((a) => a.commit),
    ...(p.mergeSteps ?? []).map((step) => step.headSha),
  ];
  return new Set(heads.flatMap((h) => (h ? [h.toLowerCase()] : [])));
}

/** A criterion as its issue's own latest verdict reads it, before any release weighs it (`criterionReadingsAt`). */
export function criterionView(
  c: Pick<CriterionWithVerdict, 'n' | 'statement'> & { latest: LatestReading | null },
  voidedBy: Date | undefined,
): ReleaseCriterionView {
  const stale =
    voidedBy && c.latest && new Date(c.latest.createdAt).getTime() <= voidedBy.getTime();
  const latest = stale ? null : c.latest;
  return {
    n: c.n,
    statement: c.statement,
    standing: criterionStandingOf(latest),
    bc: null,
    identity: latest ? identityPhraseOf(latest) : null,
    reason: latest?.reason ?? null,
    judgedAt: latest?.createdAt ?? null,
    judgedBy: latest?.authorAgency ?? null,
    // set by `criteriaAt`, which reads every verdict by the verified rule
    proven: false,
    unverified: null,
  };
}

function overOf(
  served: ReleaseProof['served'],
  issueId: string,
  build: string,
  sha: string,
  heads: ReadonlySet<string>,
) {
  const held = served?.get(issueId);
  if (!held) return undefined;
  for (const head of [build, ...heads]) {
    const over = head === sha ? undefined : held.get(carriageKey(head, sha));
    if (over) return over;
  }
  return undefined;
}

/**
 * How a commit verdict judged at a later build, or an earlier one it descends from (ISS-2379 c6), stands
 * on the release whose build is `build`: `carried` (`served-carriage.ts`), else why not; null otherwise.
 */
function laterBuildReading(
  v: CarriedVerdict,
  issueId: string,
  build: string | null,
  served: ReleaseProof['served'],
  heads: ReadonlySet<string> = new Set(),
): { carried: true; words?: string } | { carried: false; why: string } | null {
  const sha = v.identityKind === 'commit' ? v.commitSha?.trim().toLowerCase() : null;
  if (!sha || build === null || sha === build.trim().toLowerCase()) return null;
  const over = overOf(served, issueId, build, sha, heads);
  if (!over) return null;
  if ('earlier' in over) {
    const read = carriedToLanding(build, sha, v.covers, over.earlier);
    if (!read) return null;
    return read.kind === 'carried'
      ? { carried: true, words: read.words }
      : { carried: false, why: read.why };
  }
  if (over.carries === 'unchanged') return { carried: true };
  return {
    carried: false,
    why: `judged at \`${sha.slice(0, 12)}\`, not at this release's build \`${build.slice(0, 12)}\`, and it counts here only where that build carries this release's change unchanged: ${over.why}`,
  };
}

/**
 * An issue's criteria as the release whose build is `build` counts them, by the one rule every count
 * of proof reads (contracts `verified-rule.ts:verifiedOf`, REQ-35 decision 7b261fca): of the verdicts on that build,
 * the one the criterion stands on is the judge's, and only a pass the rule counts as verified proves
 * it. A short never does, nor the builder's own pass, whatever the project's `qa`; where neither
 * counts, `unverified` says why. A release with no cut build reads every verdict since the last
 * reopen, its newest shown; one with a build reads only the verdicts judged on that build
 * (`judgedOnReleaseBuild`: on a project naming a testing environment, a runtime verdict at it and
 * never a commit one, REQ-36 BC-18), so a verdict on an earlier build never counts, and none on it
 * reads not judged — "Not judged on <environment>" where the project names one (BC-19). A verdict
 * judged on a release counts on release `version`, which carries the issue, where it names that
 * release, one it carries, or a later one carrying it (`versionsCountedOn`, ISS-900, ISS-1280). A
 * code-property criterion, which only the review judges, also counts its commit verdicts since the
 * last reopen, at any build (`countedForClass`, ISS-914).
 * A commit pass naming an owner's decision that accepts its proof counts at any build and reads
 * `accepted` on that decision, never proven (REQ-36 BC-22), unless its landing earned it (FB-515).
 */
export function criteriaAt(
  issue: IssueFact,
  build: string | null,
  proof: ReleaseProof,
  version: string | null = null,
  /** When the release shipped; absent, as its record says (ISS-900), null where it has not. */
  shippedAt?: Date | null,
): ReleaseCriterionView[] {
  return criterionReadingsAt(issue, build, proof, version, shippedAt).map((r) => r.view);
}

/**
 * One carried criterion as its release weighs it (`criterionReadingsAt`): the view its record shows,
 * and the verdicts behind it that a page reads its known issues and media from. The header, the
 * list's bar and every list on the page read these, so a release never says two numbers (ISS-1001).
 */
export interface CriterionReading {
  view: ReleaseCriterionView;
  /** The verdict it stands on at the release's build, or on a release it counts; null where none does. */
  onBuild: CarriedVerdict | null;
  /** The newest verdict it earned anywhere, so one judged elsewhere says where. */
  newest: CarriedVerdict | null;
  /** Proven by the building run's own pass, counted only under the builder-pass cutover. */
  underCutover: boolean;
}

/** The one weighing behind `criteriaAt`, each criterion with the verdicts it was read by. */
export function criterionReadingsAt(
  issue: IssueFact,
  build: string | null,
  { judge, judgedOn, released, landing, served }: ReleaseProof,
  version: string | null = null,
  shippedAt: Date | null = version === null ? null : (released?.shipped.get(version)?.at ?? null),
  heads: ReadonlySet<string> = new Set(),
): CriterionReading[] {
  const versions = versionsCountedOn(released, version, issue.id);
  const reader = { shippedAt, build, judgedOn, versions };
  const reopenedAt = issue.reopenedAt?.toISOString() ?? null;
  function readingOf(c: (typeof issue.criteria)[number]): CriterionReading {
    const cls = issue.classes.get(c.n) ?? null;
    const before = voidedStillRead(issue, c.n, reader);
    const newestFirst = [...(issue.verdicts.get(c.n) ?? []), ...before].sort((a, b) =>
      b.at.localeCompare(a.at),
    );
    const later = (v: CarriedVerdict) => laterBuildReading(v, issue.id, build, served, heads);
    const atHead = (v: CarriedVerdict) =>
      judgedOn === null &&
      v.identityKind === 'commit' &&
      heads.has(v.commitSha?.trim().toLowerCase() ?? '');
    const inLineage = (v: CarriedVerdict) => {
      const sha = v.identityKind === 'commit' ? v.commitSha?.trim().toLowerCase() : null;
      if (!sha || build === null || judgedOn !== null) return false;
      if (atHead(v)) return true;
      const over = overOf(served, issue.id, build, sha, heads);
      return !!over && 'earlier' in over && over.earlier.kind === 'descends';
    };
    const fixedAt = newestFirst.find(
      (v) => v.verdict === 'pass' && unverifiedWhy(v, judge) === null && inLineage(v),
    )?.at;
    const counted = newestFirst.filter(
      (v) =>
        (countedForClass(v, cls, build, judgedOn, versions, reopenedAt) ||
          later(v)?.carried === true ||
          (v.verdict === 'pass' && atHead(v))) &&
        !(fixedAt && (v.verdict === 'fail' || v.verdict === 'short') && v.at < fixedAt),
    );
    const read = verifiedOf(counted, judge);
    const stands = read.stands;
    const byRule = read.proven && stands?.identityKind !== 'commit_unresolved';
    // on a landing basis a criterion its issue earned at its landing is proven on the release too
    // (FB-515): the issue's own weighing (`criteria-basis.ts:landingCriteriaReports`) decides it
    const proven = byRule || (landing?.get(issue.id)?.earned.has(c.n) ?? false);
    const unjudgedThere = build !== null && judgedOn !== null && !stands;
    // a pass at a later build that is not counted says what its carriage could not show (ISS-1290)
    const uncarried = newestFirst
      .filter((v) => v.verdict === 'pass')
      .map(later)
      .find((r) => r?.carried === false);
    const unverified = proven
      ? null
      : unjudgedThere
        ? unjudgedOnReleaseWhy(cls, judgedOn, build)
        : (read.why ?? (stands ? null : (uncarried?.why ?? null)));
    // with no build, only a verdict judged on a release names what it stands on (ISS-900)
    const onBuild = build === null && stands?.identityKind !== 'release' ? null : stands;
    const reading = {
      newest: newestFirst[0] ?? null,
      onBuild,
      underCutover: byRule && stands !== null && countedUnderCutover(stands, judge),
    };
    if (build === null && onBuild === null)
      return { ...reading, view: { ...c, proven, unverified } };
    const at = build ?? '';
    const carriedTo = proven && onBuild ? later(onBuild) : null;
    const carriedWords = carriedTo?.carried ? carriedTo.words : undefined;
    const acceptedOn = !proven && onBuild?.acceptedOn ? onBuild.acceptedOn : null;
    return {
      ...reading,
      view: {
        ...c,
        standing: !onBuild
          ? 'unjudged'
          : onBuild.identityKind === 'commit_unresolved'
            ? 'unresolved'
            : acceptedOn
              ? 'accepted'
              : onBuild.verdict,
        identity: onBuild
          ? onBuild.identityKind === 'release'
            ? `release ${onBuild.releaseVersion}`
            : onBuild.identityKind === 'commit'
              ? commitIdentityPhrase(onBuild.commitSha)
              : judgedOn === null
                ? commitIdentityPhrase(at)
                : `runtime ${at.slice(0, 12)} on ${judgedOn}`
          : null,
        reason: onBuild?.reason ?? null,
        judgedAt: onBuild?.at ?? null,
        judgedBy: onBuild?.agency ?? null,
        proven,
        unverified,
        ...(acceptedOn ? { acceptedOn } : {}),
        ...(carriedWords ? { carried: carriedWords } : {}),
      },
    };
  }

  return issue.criteria.map((c) => {
    const reading = readingOf(c);
    // judged after the release: only where no verdict stands on it, a verdict being the proof it asks for
    const standing = reading.view.standing;
    if (
      issue.afterRelease.has(c.n) &&
      !reading.view.proven &&
      (standing === 'unjudged' || standing === 'skipped')
    ) {
      return { ...reading, view: { ...reading.view, afterRelease: true as const } };
    }
    return reading;
  });
}
