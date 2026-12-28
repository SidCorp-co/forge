// A release is judged ONCE for its whole roster, on that release's served build (ISS-1638, owner
// 2026-12-06, REQ-122 BC-11): one call carries every verdict for every issue the release carried, at
// the identity of the commit the release shipped, so no issue waits for dev to stop moving and none
// is judged on a later build. The verdicts are the ordinary verdict door's (`addVerdict`), so a fail
// reopens its issue as any fail does. A second call for the same release is refused by name, and a
// commit that is not the release's own is refused by name: the verdict would count on no release.

import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues, pipelineRuns } from '../db/schema.js';
import { addVerdicts } from '../issues/index.js';
import { refuser } from '../lib/refusal.js';
import { sameIdentity } from '../messaging/verdict-identity.js';
import { writeRunMetadata } from '../pipeline/index.js';
import { releaseHeadOf } from './release-read.js';

export type RosterJudgementCode =
  | 'ROSTER_JUDGEMENT_REFUSED'
  | 'ROSTER_RELEASE_NOT_SHIPPED'
  | 'ROSTER_NOT_RELEASE_HEAD'
  | 'ROSTER_NOT_RECORDED'
  | 'ROSTER_ALREADY_JUDGED'
  | 'ROSTER_ISSUE_NOT_ROSTERED'
  | 'ROSTER_JUDGEMENT_EMPTY';
const refuse = refuser<RosterJudgementCode>('ROSTER_JUDGEMENT_REFUSED');
const WHOLE = /^[0-9a-f]{40}$/;

export interface RosterVerdict {
  /** An issue of the release's roster, by uuid or `ISS-n` key. */
  issue: string;
  criterion: number;
  verdict: 'pass' | 'short' | 'fail' | 'skipped';
  reason: string;
}

export interface RosterJudgementInput {
  projectId: string;
  version: string;
  /** The commit the release shipped and its build serves. */
  commit: string;
  verdicts: readonly RosterVerdict[];
  run?: string | undefined;
  author: { userId: string; deviceId: string | null; agency: 'human' | 'agent' };
}

export async function rosterJudgedAt(
  projectId: string,
  versions: readonly string[],
): Promise<Map<string, string>> {
  if (versions.length === 0) return new Map();
  const rows = await db
    .select({
      version: pipelineRuns.releaseVersion,
      at: sql<string | null>`${pipelineRuns.metadata} -> 'rosterJudgement' ->> 'at'`,
    })
    .from(pipelineRuns)
    .where(
      and(
        eq(pipelineRuns.projectId, projectId),
        inArray(pipelineRuns.releaseVersion, [...versions]),
      ),
    );
  return new Map(rows.flatMap((r) => (r.version && r.at ? [[r.version, r.at]] : [])));
}

/** Record the one judgement of a shipped release's roster, or refuse it by name. */
export async function judgeRoster(input: RosterJudgementInput) {
  if (input.verdicts.length === 0) {
    throw refuse(
      'ROSTER_JUDGEMENT_EMPTY',
      'a roster judgement names at least one verdict: { issue, criterion, verdict, reason }.',
      'verdicts',
    );
  }
  const [run] = await db
    .select({ id: pipelineRuns.id, metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(
      and(
        eq(pipelineRuns.projectId, input.projectId),
        eq(pipelineRuns.releaseVersion, input.version),
        isNotNull(pipelineRuns.releaseReleasedAt),
      ),
    )
    .limit(1);
  if (!run) {
    throw refuse(
      'ROSTER_RELEASE_NOT_SHIPPED',
      `release ${input.version} has not shipped in this project, so no build of it is served to judge.`,
      'version',
    );
  }
  const meta = (run.metadata ?? {}) as {
    roster?: string[];
    rosterJudgement?: { at: string };
  };
  // the head its page shows (ISS-2093): a recorded release keeps none on a finish, only on its ledger
  const head = await releaseHeadOf(input.projectId, input.version, run.id);
  const shipped = head?.trim().toLowerCase() ?? '';
  const commit = input.commit.trim().toLowerCase();
  // a head an agent recorded short is the build a whole commit extending it names
  const extended = WHOLE.test(commit) && sameIdentity(shipped, commit, { abbreviating: true });
  if (shipped === '' || (shipped !== commit && !extended)) {
    throw refuse(
      'ROSTER_NOT_RELEASE_HEAD',
      `a roster is judged at the head its release's page names${shipped ? ` (${shipped.slice(0, 12)})` : ', and this release names none'}, not ${commit.slice(0, 12)}: a verdict on another build counts on no release.`,
      'commit',
    );
  }
  if (meta.rosterJudgement) {
    throw refuse(
      'ROSTER_ALREADY_JUDGED',
      `release ${input.version} was judged once for its whole roster at ${meta.rosterJudgement.at}; a later finding is a verdict on its own issue, or a watch.`,
    );
  }
  // the roster is the run's own record, written as its finish closes it: an issue's claim is let go
  // as the run completes, so it names nothing of a shipped release
  const recorded = meta.roster ?? [];
  if (recorded.length === 0) {
    throw refuse(
      'ROSTER_NOT_RECORDED',
      `release ${input.version} recorded no roster on its run (it shipped before a run kept one), so there is no issue list to judge it against; judge each issue with its own verdict.`,
      'version',
    );
  }
  const roster = await db
    .select({ id: issues.id, issSeq: issues.issSeq, projectId: issues.projectId })
    .from(issues)
    .where(and(eq(issues.projectId, input.projectId), inArray(issues.id, recorded)));
  const byRef = new Map<string, (typeof roster)[number]>();
  for (const r of roster) {
    byRef.set(r.id, r);
    byRef.set(`ISS-${r.issSeq}`, r);
  }
  for (const v of input.verdicts) {
    if (!byRef.has(v.issue.trim())) {
      throw refuse(
        'ROSTER_ISSUE_NOT_ROSTERED',
        `${v.issue} is not on release ${input.version}'s roster (${roster.map((r) => `ISS-${r.issSeq}`).join(', ') || 'empty'}).`,
        'verdicts',
      );
    }
  }
  const stamp = (tx: Parameters<typeof writeRunMetadata>[2], verdicts: number) =>
    writeRunMetadata(
      run.id,
      {
        merge: {
          rosterJudgement: {
            at: new Date().toISOString(),
            commit,
            verdicts,
            issues: [...new Set(input.verdicts.map((v) => byRef.get(v.issue.trim())?.id))],
          },
        },
        touch: false,
      },
      tx,
    );
  const out = await addVerdicts(
    input.verdicts.map((v) => {
      const issue = byRef.get(v.issue.trim()) as (typeof roster)[number];
      return {
        issue: { id: issue.id, projectId: issue.projectId },
        draft: {
          criterion: v.criterion,
          verdict: v.verdict,
          reason: v.reason,
          identity: { kind: 'commit', sha: commit },
          evidence: [],
          judge: 'qa',
        } as never,
        run: input.run,
        author: {
          userId: input.author.userId,
          deviceId: input.author.deviceId,
          agency: input.author.agency,
        },
      };
    }),
    (tx) => stamp(tx, input.verdicts.length),
  );
  const written = out.map((w) => w.id);
  return { release: input.version, commit, verdicts: written };
}
