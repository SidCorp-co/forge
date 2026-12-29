import type { RequirementCoverage, RequirementWaitingKind } from '@forge/contracts/requirements';
import { type Said, say } from '@forge/contracts/said';
import { type WaitingOn, waitingOn } from '@forge/contracts/standing';
import { verdictExercised } from '@forge/contracts/verdict-identity';
import type { VerifiedJudge } from '@forge/contracts/verified-rule';
import type { TurnGroup } from '../lib/attention-group.js';
import { askedOnRelease, holdsFor, type LiveBuildHolds } from './standing-identity.js';
import { criterionName, issueName, issuesNamed, joinNames, namesOf } from './standing-names.js';

export interface Turn {
  group: TurnGroup;
  waitingOn: WaitingOn<RequirementWaitingKind>;
}

const wait = (who: Said, act: Said, rule: Said): WaitingOn<RequirementWaitingKind> =>
  waitingOn('agent', { who, act, rule });

export const JUDGE_WHO: Record<VerifiedJudge, Said> = {
  self: say('standing.who.master'),
  independent: say('standing.who.independentJudge'),
  builder: say('standing.who.master'),
};

const MASTER = say('standing.who.master');

const keysOf = (keys: readonly string[]) => [...new Set(keys)].join(', ');
const openLinks = (c: RequirementCoverage) =>
  c.issues.filter((l) => !l.stale && (!verdictExercised(l.verdict) || l.notCounted !== null));
const unjudgedKeys = (rows: readonly RequirementCoverage[]) =>
  keysOf(rows.flatMap((c) => openLinks(c).map((l) => l.displayId)));
const staleLinks = (rows: readonly RequirementCoverage[]) =>
  rows.flatMap((c) => c.issues.filter((l) => l.stale));
const staleKeys = (rows: readonly RequirementCoverage[]) =>
  keysOf(staleLinks(rows).map((l) => l.displayId));
const failingNames = (rows: readonly RequirementCoverage[]) => {
  const named = rows.flatMap((c) => {
    const counts = c.counts;
    if (!counts) return [];
    if (counts.source !== 'issue') return ['the requirement'];
    return [
      `“${issueName(c.issues.find((l) => l.displayId === counts.displayId)?.title ?? counts.displayId)}”`,
    ];
  });
  return joinNames([...new Set(named)]);
};

const codesOf = (rows: readonly RequirementCoverage[]) => rows.map((c) => c.code).join(', ');
const criteriaOf = (rows: readonly RequirementCoverage[]) => namesOf(rows.map(criterionName));
export const criteriaNamed = (rows: readonly RequirementCoverage[]) => ({
  criteria: criteriaOf(rows),
});
const issuesOf = (links: readonly { title: string }[]) => issuesNamed(links.map((l) => l.title));

type CodesAct =
  | 'standing.act.fileOrRevise'
  | 'standing.act.trace'
  | 'standing.act.judgeShipped'
  | 'standing.act.readLiveBuild';

// refused by name over none: REQ-78 read "file an issue for , or revise the requirement" when every criterion fell through the turn's other branches
export function codesAct(key: CodesAct, rows: readonly RequirementCoverage[]): Said {
  if (rows.length === 0) {
    throw new Error(
      `${key} composed over no code: a requirement's turn names an act over its criteria only where one is owed it`,
    );
  }
  return say(key, { criteria: criteriaOf(rows) });
}

// unknown, never unproven: after a deploy, until the served-ancestry pass reads the (judged, served) pair, judging again or filing work changes nothing
export const awaitsAncestry = (c: RequirementCoverage): boolean => {
  const judged = [...c.issues, ...c.verdicts].filter(
    (l) => !l.stale && verdictExercised(l.verdict),
  );
  return judged.length > 0 && judged.every((l) => l.awaitsAncestry === true);
};

export const ancestryTurn = (pending: readonly RequirementCoverage[], rule: Said): Turn => ({
  group: 'waiting',
  waitingOn: waitingOn('release', {
    who: say('standing.who.liveBuildRead'),
    act: codesAct('standing.act.readLiveBuild', pending),
    rule,
  }),
});

const judgedUncounted = (c: RequirementCoverage) => {
  const current = [...c.issues, ...c.verdicts].filter((l) => !l.stale);
  return (
    c.why !== null &&
    current.length > 0 &&
    current.every(
      (l) => verdictExercised(l.verdict) && l.notCounted !== null && l.inLiveBuild !== true,
    )
  );
};

// where production names no commit it serves, a verdict counts on a release its agent recorded; with none recorded no judgement can count yet
export type ReleaseAsk = { version: string } | 'none' | null;

export type IssueReleaseAsk = (issueId: string) => ReleaseAsk;

const askedOf = (rows: readonly RequirementCoverage[], askOf: IssueReleaseAsk) =>
  rows.flatMap((c) =>
    openLinks(c).map((l) => ({
      code: c.code,
      criterion: criterionName(c),
      key: l.displayId,
      title: l.title,
      ask: askOf(l.issueId),
    })),
  );
type Asked = ReturnType<typeof askedOf>[number];
const keysIn = (links: readonly Asked[]) => keysOf(links.map((l) => l.key));
const namedIn = (links: readonly Asked[]) => ({
  criteria: namesOf(links.map((l) => l.criterion)),
  issues: issuesOf(links),
});

function versionsIn(links: readonly Asked[]): string {
  const of = (l: Asked) => (l.ask && l.ask !== 'none' ? l.ask.version : '');
  const versions = [...new Set(links.map(of))];
  if (versions.length === 1) return versions[0] ?? '';
  return versions.map((v) => `${v} (${keysIn(links.filter((l) => of(l) === v))})`).join(', ');
}

export function releaseAskOf(live: LiveBuildHolds | null | undefined): ReleaseAsk {
  const line = askedOnRelease(live);
  if (!line) return null;
  return line.live ? { version: line.live.version } : 'none';
}

export const issueReleaseAskOf =
  (live: LiveBuildHolds | null | undefined): IssueReleaseAsk =>
  (issueId) =>
    releaseAskOf(holdsFor(live ?? null, issueId));

export const releaseAsksOf = (live: LiveBuildHolds | null | undefined) =>
  [releaseAskOf(live), issueReleaseAskOf(live)] as const;

export function releaseTurn(
  judge: VerifiedJudge | null,
  release: Exclude<ReleaseAsk, null>,
  criteria: { criteria: string },
  rule: Said,
): Turn {
  if (release === 'none') {
    return { group: 'waiting', waitingOn: wait(MASTER, say('standing.act.recordRelease'), rule) };
  }
  return {
    group: 'waiting',
    waitingOn: wait(
      JUDGE_WHO[judge ?? 'self'],
      say('standing.act.judgeOnRelease', { ...criteria, version: release.version }),
      rule,
    ),
  };
}

export interface RequirementRevisions {
  readonly criteria: readonly {
    code: string;
    sinceRevision: number;
    retiredRevision: number | null;
  }[];
  readonly revisions: readonly { revision: number; state: string; decidedAt: Date | null }[];
  readonly currentRevision: number | null;
}

function headAt(
  revisions: readonly { revision: number; state: string; decidedAt: Date | null }[],
  at: Date,
): number | null {
  const accepted = revisions.filter(
    (r) =>
      (r.state === 'current' || r.state === 'superseded') &&
      r.decidedAt !== null &&
      r.decidedAt <= at,
  );
  return accepted.length > 0 ? Math.max(...accepted.map((r) => r.revision)) : null;
}

// a criterion proves a BC of its own issue's requirement, so a BC added after every linked issue was built is owed an issue of its own or a revision
export function carriedByLinked(
  live: readonly { plannedRevision?: number | null; closedAt: Date | null }[],
  { criteria, revisions, currentRevision: current }: RequirementRevisions,
): (code: string) => boolean {
  const builtAt = live.map(
    (issue) =>
      issue.plannedRevision ??
      (issue.closedAt ? headAt(revisions, issue.closedAt) : null) ??
      current,
  );
  return (code) =>
    builtAt.some(
      (built) =>
        built === null ||
        criteria.some(
          (c) =>
            c.code === code &&
            c.sinceRevision <= built &&
            (c.retiredRevision === null || c.retiredRevision > built),
        ),
    );
}

// the judge's acts go first, since they need no new work, then a trace; the rule names every unproven BC and every act naming criteria names at least one (`codesAct`)
export function proofTurn(
  judge: VerifiedJudge | null,
  live: readonly { status: string; plannedRevision?: number | null; closedAt: Date | null }[],
  coverage: readonly RequirementCoverage[],
  release: ReleaseAsk = null,
  issueRelease: IssueReleaseAsk = () => release,
  requirement: RequirementRevisions | null = null,
): Turn | null {
  const unproven = coverage.filter((c) => c.verdict !== 'passing');
  if (live.length === 0 || !live.every((i) => i.status === 'closed') || unproven.length === 0) {
    return null;
  }
  const unread = unproven.filter(
    (c) => c.verdict === 'not_judged' || c.verdict === 'stale' || c.verdict === 'not_live',
  );
  const pending = unread.filter(awaitsAncestry);
  const unjudged = unread.filter((c) => !awaitsAncestry(c));
  const judgeable = unjudged.filter((c) => unjudgedKeys([c]) !== '');
  const retie = unjudged.filter((c) => unjudgedKeys([c]) === '' && staleKeys([c]) !== '');
  const rejudge = unjudged.filter((c) => !judgeable.includes(c) && !retie.includes(c));
  const failing = unproven.filter((c) => c.verdict === 'failing');
  const gaps = unproven.filter((c) => c.verdict === 'gap');
  const parts = [
    unjudged.length > 0
      ? say(
          unjudged.length === 1 ? 'requirements.rule.unjudgedOne' : 'requirements.rule.unjudged',
          {
            codes: codesOf(unjudged),
          },
        )
      : null,
    pending.length > 0
      ? say(
          pending.length === 1
            ? 'requirements.rule.ancestryUnreadOne'
            : 'requirements.rule.ancestryUnread',
          {
            codes: codesOf(pending),
          },
        )
      : null,
    unjudged.length > 0 && release === 'none' ? say('requirements.rule.noReleaseRecorded') : null,
    failing.length > 0 ? say('requirements.rule.failed', { codes: codesOf(failing) }) : null,
    gaps.length > 0 ? say('requirements.rule.untraced', { codes: codesOf(gaps) }) : null,
  ].filter((p): p is Said => p !== null);
  const rule = say('requirements.rule.notDelivered', {
    parts,
    undeclared: judge === null ? say('requirements.rule.noJudge') : null,
  });
  const asked = askedOf(judgeable, issueRelease);
  const onRelease = asked.filter((l) => l.ask !== null && l.ask !== 'none');
  const uncountedCodes = new Set(judgeable.filter(judgedUncounted).map((c) => c.code));
  const byCommit = asked.filter((l) => l.ask === null && !uncountedCodes.has(l.code));
  const uncounted = judgeable.filter(
    (c) => uncountedCodes.has(c.code) && asked.some((l) => l.code === c.code && l.ask === null),
  );
  if (onRelease.length > 0) {
    return {
      group: 'waiting',
      waitingOn: wait(
        JUDGE_WHO[judge ?? 'self'],
        say('standing.act.judgeOnReleaseOn', {
          ...namedIn(onRelease),
          version: versionsIn(onRelease),
        }),
        rule,
      ),
    };
  }
  if (byCommit.length > 0) {
    return {
      group: 'waiting',
      waitingOn: wait(
        JUDGE_WHO[judge ?? 'self'],
        say('standing.act.judgeOn', namedIn(byCommit)),
        rule,
      ),
    };
  }
  if (uncounted.length > 0) {
    // every judgement was recorded and counts on no build: the judge is told why and what would count
    const why =
      uncounted.length === 1
        ? (uncounted[0]?.why ?? '')
        : uncounted.map((c) => `${c.code}: ${c.why}`).join('; ');
    return {
      group: 'waiting',
      waitingOn: wait(
        JUDGE_WHO[judge ?? 'self'],
        say('standing.act.uncounted', { criteria: criteriaOf(uncounted), why }),
        rule,
      ),
    };
  }
  if (asked.length > 0) {
    return releaseTurn(judge, 'none', { criteria: namedIn(asked).criteria }, rule);
  }
  if (release && unjudged.length > 0)
    return releaseTurn(judge, release, criteriaNamed(unjudged), rule);
  if (retie.length > 0) {
    return {
      group: 'waiting',
      waitingOn: wait(
        JUDGE_WHO[judge ?? 'self'],
        say('standing.act.retie', {
          criteria: criteriaOf(retie),
          issues: issuesOf(staleLinks(retie)),
        }),
        rule,
      ),
    };
  }
  if (rejudge.length > 0) {
    return {
      group: 'waiting',
      waitingOn: wait(
        JUDGE_WHO[judge ?? 'self'],
        codesAct('standing.act.judgeShipped', rejudge),
        rule,
      ),
    };
  }
  if (failing.length > 0) {
    return {
      group: 'waiting',
      waitingOn: wait(
        MASTER,
        say('standing.act.fixFailing', {
          criteria: criteriaOf(failing),
          issues: failingNames(failing),
        }),
        rule,
      ),
    };
  }
  if (gaps.length > 0) {
    const carries = requirement ? carriedByLinked(live, requirement) : () => true;
    const traceable = gaps.filter((c) => carries(c.code));
    // the trace act also offers recording it undelivered: a revision is read here, never the code (FB-1760)
    return {
      group: 'waiting',
      waitingOn: wait(
        MASTER,
        traceable.length > 0
          ? codesAct('standing.act.trace', traceable)
          : codesAct('standing.act.fileOrRevise', gaps),
        rule,
      ),
    };
  }
  return ancestryTurn(pending, rule);
}
