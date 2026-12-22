// The verdict each live criterion of an issue stands on, for readers that weigh it against a build of
// their own: a landed build (`release-batch/landed-build.ts`), and the runtime weighing of a release
// (`release-batch/runtime-weighing.ts`). The verified rule picks it (`criteria-verdicts.ts:standingOn`).

import { judgedOnOf } from '@forge/contracts/delivery-policy';
import { projectGate } from '@forge/contracts/gate-profiles';
import type { CriterionClass } from '@forge/contracts/issue-design';
import type { ReleasedLine } from '@forge/contracts/released-line';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { recognisableIdentity } from '../messaging/verdict-identity.js';
import { listCriteria } from './criteria/store.js';
import { type CriterionVerdict, latestByNumber } from './criteria-verdicts.js';
import { criterionRoutesOf } from './design-record.js';
import { issueCoresOf } from './display-ids.js';
import { readJudge, readProjectDocument } from './ports.js';
import { releasedLineOf } from './released-line-reads.js';
import { declaresProduction, standingOn, standingsOn } from './standing-on.js';
import { issueIdentities } from './verdict-standing.js';

/** One live criterion and the verdict it stands on by the verified rule; null where none was recorded. */
export interface StandingCriterion {
  readonly criterion: number;
  readonly verdict: CriterionVerdict | null;
  /** The class the issue's recorded design gives it (REQ-36 BC-2); null or absent where none is recorded. */
  readonly class?: CriterionClass | null;
}

/** One issue's live criteria as a landed build weighs them (`standingCriteriaOf`). */
export interface IssueStandingCriteria {
  owes: boolean;
  /** The project's testing environment (`delivery.judgedOn`, REQ-36 BC-18), or null where it names none. */
  judgedOn: string | null;
  /** The project's release record where its production names no commit it serves, which a verdict on
   *  a release is weighed on (ISS-900, `released-line-reads.ts`); null on any other project. */
  released: ReleasedLine | null;
  criteria: StandingCriterion[];
}

/**
 * Each issue's live criteria and the verdict each stands on (`standingOn`), for a reader that weighs
 * them against a build of its own (`release-batch/landed-build.ts`). `owes` is false where the
 * project's document says `delivery.verdictsRequired: false`: its issues owe no verdict.
 */
export async function standingCriteriaOf(
  issueIds: readonly string[],
): Promise<Map<string, IssueStandingCriteria>> {
  const out = new Map<string, IssueStandingCriteria>();
  if (issueIds.length === 0) return out;
  // each issue's project from the request's one read of its issues (`display-ids.ts:issueCoresOf`,
  // ISS-1070 r12): every project's landings a read weighs ask it in one statement
  const rows = [...(await issueCoresOf(issueIds)).values()].map(({ id, projectId }) => ({
    id,
    projectId,
  }));
  const ids = [...new Set(rows.map((r) => r.projectId))];
  // the release record waits on nothing below and nothing below waits on it: it is asked at once
  const releasedOf = new Map(
    ids.map((projectId) => [projectId, releasedLineOf(projectId)] as const),
  );
  for (const read of releasedOf.values()) read.catch(() => undefined);
  const projects = new Map(
    await Promise.all(
      ids.map(async (projectId) => {
        const [read, judge] = await Promise.all([
          readProjectDocument(projectId),
          readJudge(projectId),
        ]);
        const document = read?.document;
        return [
          projectId,
          {
            owes: projectGate(document, null, 'release_criteria').mode !== 'off',
            judgedOn: judgedOnOf(document?.delivery),
            production: declaresProduction(document),
            judge,
          },
        ] as const;
      }),
    ),
  );
  const projectOf = (id: string) => projects.get(rows.find((r) => r.id === id)?.projectId ?? '');
  const standings = await standingsOn(
    rows.map((r) => r.id),
    (id) => projectOf(id)?.judge ?? null,
    (id) => projectOf(id)?.production ?? true,
  );
  const routes = await criterionRoutesOf(
    [...standings.values()].flatMap((s) => s.criteria.map((c) => c.id)),
  );
  const released = new Map(
    await Promise.all(ids.map(async (id) => [id, await releasedOf.get(id)] as const)),
  );
  for (const row of rows) {
    const project = projects.get(row.projectId);
    const stands = standings.get(row.id) ?? { criteria: [], unverified: new Map() };
    const latest = latestByNumber(stands.criteria, stands.unverified);
    out.set(row.id, {
      owes: project?.owes ?? true,
      judgedOn: project?.judgedOn ?? null,
      released: released.get(row.projectId) ?? null,
      criteria: stands.criteria.map((c) => ({
        criterion: c.n,
        verdict: latest.get(c.n) ?? null,
        class: routes.get(c.id)?.class ?? null,
      })),
    });
  }
  return out;
}

/** What `release-batch/runtime-weighing.ts` weighs for these issues — the project's unclaimed
 *  `awaiting_release` rows where none are named: each one's landing commit, oldest merge first,
 *  and every commit a verdict their criteria stand on was judged at (ISS-1368). */
export async function verdictWeighingInputs(
  projectId: string,
  issueIds?: readonly string[],
): Promise<{ rows: Array<{ id: string; landing: string | null }>; judged: string[] }> {
  if (issueIds && issueIds.length === 0) return { rows: [], judged: [] };
  const scope = issueIds
    ? inArray(issues.id, [...issueIds])
    : and(eq(issues.status, 'awaiting_release'), isNull(issues.releaseBatchRunId));
  const rows = await db
    .select({
      id: issues.id,
      sessionContext: issues.sessionContext,
      mergedCommitSha: issues.mergedCommitSha,
    })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), scope))
    .orderBy(sql`${issues.mergedAt} ASC NULLS LAST`, issues.id);
  const judged = new Set<string>();
  const judge = rows.length === 0 ? null : await readJudge(projectId);
  for (const row of rows) {
    // the commit each criterion's verdict names, which a reopen's void does not move (`standingOn`)
    const stands = await standingOn(row.id, await listCriteria(db, row.id), judge, true);
    for (const verdict of latestByNumber(stands.criteria, stands.unverified).values()) {
      if (verdict.at && recognisableIdentity(verdict.at.value)) judged.add(verdict.at.value.trim());
    }
  }
  return {
    rows: rows.map((row) => ({ id: row.id, landing: issueIdentities(row).source })),
    judged: [...judged],
  };
}
