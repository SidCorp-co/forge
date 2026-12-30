// Landing on the working branch IS the delivery under release mode `none`: verdicts count on the landing, never a production probe.
// A pass at a later head counts only on a record made at that head; one at a commit the landing does not descend from judged another build.

import type { MergedHead } from '@forge/contracts/landing-artifacts';
import { releaseThroughChangeRequests } from '@forge/contracts/releases';
import { type JudgedBuild, verdictEarns } from '@forge/contracts/verdict-identity';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerId } from '../db/read-memo.js';
import {
  type Carriage,
  carriageKey,
  currentMarkClaims,
  type IssueCore,
  issueCoresOf,
  type StandingCriterion,
  standingCriteriaOf,
} from '../issues/index.js';
import { readProjectDocument } from '../project-config/index.js';
import { type AncestryPair, pairKey } from '../runners/index.js';
import { changeRequestBuildsOf } from './change-request-build.js';
import { RELEASE_RECORD_SOURCE } from './claim-conflicts.js';
import { resolveReleaseDeclaration } from './gate.js';
import { ancestryOf, type JudgedBuildDeps } from './judged-build.js';
import type { JudgedAgainst } from './landed-build-holds.js';
import {
  heldWhereNoneOwed,
  judgedCommit,
  type LandedCriterion,
  weighLiveOnly,
  weighOnLanded,
} from './landed-weighing.js';
import { recordedHolding } from './recorded-holding.js';
import { persistedCarriage } from './served-ancestry.js';

const WHOLE = /^[0-9a-f]{40}$/;

export const LANDED_VERIFICATION = 'landed';

export type LandedBuild =
  | {
      sha: string;
      from: 'record' | 'merge' | 'mark' | 'ahead' | 'change-request' | 'landed';
      basis: string;
      via?: string | null;
      head?: MergedHead | null;
    }
  | {
      sha: null;
      why: string;
      unread?: true;
    };

export type Delivery = 'landing' | 'change-request';

export async function deliveryOf(projectId: string): Promise<Delivery | null> {
  const declared = await resolveReleaseDeclaration(projectId);
  if (declared?.kind === 'change-requests') return 'change-request';
  return declared?.kind === 'no-release' && declared.defaultBranch !== null ? 'landing' : null;
}

export async function landsAsDelivery(projectId: string): Promise<boolean> {
  return (await deliveryOf(projectId)) === 'landing';
}

export async function deliveredBuildsOf(
  projectId: string,
  delivery: Delivery,
  issueIds: readonly string[],
  opts: { ahead: boolean } = { ahead: true },
): Promise<Map<string, LandedBuild>> {
  if (delivery === 'landing') {
    const landed = await landedBuildsOf(issueIds);
    return opts.ahead ? aheadBuildsOf(projectId, landed) : landed;
  }
  const builds: Map<string, LandedBuild> = await changeRequestBuildsOf(projectId, issueIds);
  const landed = new Map([...builds].filter(([, b]) => b.sha !== null && b.from === 'landed'));
  if (!opts.ahead || landed.size === 0) return builds;
  for (const [id, b] of await aheadBuildsOf(projectId, landed)) builds.set(id, b);
  return builds;
}

export type Holding = boolean | { unread: string };

const short = (sha: string) => sha.slice(0, 12);

function recordedLandings(
  ids: readonly string[],
): Promise<Map<string, { commit: string; at: Date }>> {
  return memoizedPerId('recordedLandings', ids, recordedLandingsRead);
}

async function recordedLandingsRead(
  ids: readonly string[],
): Promise<Map<string, { commit: string; at: Date }>> {
  // read the asked issues once, then their projects' landing records once, joined: joined directly, the plan re-read each record's metadata per issue
  const rows = (await db.execute(sql`
    WITH asked AS MATERIALIZED (
      SELECT i.id, i.project_id FROM issues i
       WHERE i.id = ANY(${uuidArray(ids)}) AND i.status = 'closed'
    ), landings AS MATERIALIZED (
      SELECT r.project_id, r.metadata ->> 'commit' AS commit, r.started_at AS at,
             r.metadata -> 'issueIds' AS issue_ids
        FROM pipeline_runs r
       WHERE r.project_id IN (SELECT DISTINCT project_id FROM asked)
         AND r.metadata ->> 'source' = ${RELEASE_RECORD_SOURCE}
         AND r.metadata ->> 'verification' = ${LANDED_VERIFICATION}
    )
    SELECT DISTINCT ON (a.id) a.id::text AS id, l.commit, l.at
      FROM asked a
      JOIN landings l ON l.project_id = a.project_id AND l.issue_ids ? (a.id::text)
     ORDER BY a.id, l.at DESC
  `)) as unknown as Array<{ id: string; commit: string | null; at: Date | string }>;
  const out = new Map<string, { commit: string; at: Date }>();
  for (const r of rows) {
    const commit = r.commit?.trim().toLowerCase() ?? '';
    if (WHOLE.test(commit)) out.set(r.id, { commit, at: new Date(r.at) });
  }
  return out;
}

function noCommitWhy(
  key: string,
  row: Pick<IssueCore, 'id' | 'projectId' | 'mergedAt' | 'status' | 'landedOutsideGit'>,
): string {
  if (row.mergedAt === null) {
    return `${key} has not merged, so nothing has landed for a verdict to count on`;
  }
  const closed = row.status === 'closed';
  if (row.landedOutsideGit) {
    return closed
      ? `${key}'s merge names its landing outside git (artifacts, no commit), so no build holds it for a verdict to count on; it is closed, and shipped on its own record`
      : `${key}'s merge names its landing outside git (artifacts, no commit), so no build holds it for a verdict to count on: its holder closes it met in scope, and it ships on its own record with no release`;
  }
  return closed
    ? `${key}'s merge records no commit, so nothing says which build it landed as: it is closed, so record the commit it landed at with \`POST /api/issues/${row.id}/merge/correction\` (\`commit\`, \`reason\`), or, where it changed no code, record that no release holds it with \`POST /api/projects/${row.projectId}/shipped-in-records\` (\`issueId\`, \`version: null\`, \`evidence\`), which takes it off every draft`
    : `${key}'s merge records no commit, so nothing says which build it landed as: mark it again naming the commit it landed at (\`DELETE /api/issues/${row.id}/merge\` with \`{ reason }\`, then \`POST /api/issues/${row.id}/merge\` with \`target\` and \`commit\`)`;
}

export async function landedBuildsOf(
  issueIds: readonly string[],
): Promise<Map<string, LandedBuild>> {
  const out = new Map<string, LandedBuild>();
  const ids = [...new Set(issueIds.map((id) => id.toLowerCase()))];
  if (ids.length === 0) return out;
  const [cores, recorded, claims] = await Promise.all([
    issueCoresOf(ids),
    recordedLandings(ids),
    currentMarkClaims(ids),
  ]);
  for (const row of cores.values()) {
    const key = row.key;
    const record = recorded.get(row.id);
    const merged = row.mergedCommitSha?.trim().toLowerCase() ?? '';
    const claimed = claims.get(row.id);
    const observed = WHOLE.test(merged);
    // a merge Forge observed after the record supersedes it: the record named an earlier landing
    const superseded =
      record !== undefined &&
      observed &&
      merged !== record.commit &&
      row.mergedAt !== null &&
      row.mergedAt.getTime() > record.at.getTime();
    if (record && !superseded) {
      out.set(row.id, {
        sha: record.commit,
        from: 'record',
        basis: `${key} was closed by a landing record at \`${short(record.commit)}\``,
      });
    } else if (observed) {
      out.set(row.id, {
        sha: merged,
        from: 'merge',
        basis: record
          ? `${key} merged as \`${short(merged)}\`, which Forge observed after the landing record at \`${short(record.commit)}\` and which supersedes it`
          : `${key} merged as \`${short(merged)}\`, which Forge observed`,
        head: row.mergedHead ?? null,
      });
    } else if (claimed) {
      out.set(row.id, {
        sha: claimed,
        from: 'mark',
        basis: `${key}'s merge mark names \`${short(claimed)}\``,
      });
    } else {
      out.set(row.id, { sha: null, why: noCommitWhy(key, row) });
    }
  }
  return out;
}

export interface DeliveryHead {
  sha: string | null;
  branch: string | null;
  basis: string;
}

export async function deliveryHeadsOf(
  projectId: string,
  issueIds: readonly string[],
): Promise<Map<string, DeliveryHead> | null> {
  // `release.changeRequests` is refused beside a production environment, so the document alone says this project delivers through change requests
  if (!releaseThroughChangeRequests((await readProjectDocument(projectId))?.document)) return null;
  const out = new Map<string, DeliveryHead>();
  for (const [id, b] of await changeRequestBuildsOf(projectId, issueIds)) {
    out.set(
      id,
      b.sha === null
        ? { sha: null, branch: null, basis: b.why }
        : { sha: b.sha, branch: b.branch, basis: b.basis },
    );
  }
  return out;
}

export async function landedJudgedBuild(issue: {
  id: string;
  projectId: string;
}): Promise<JudgedBuild | null> {
  const delivery = await deliveryOf(issue.projectId);
  if (!delivery) return null;
  const build = (
    await deliveredBuildsOf(issue.projectId, delivery, [issue.id], { ahead: false })
  ).get(issue.id.toLowerCase());
  if (!build) return { sha: null, source: null, version: null, basis: 'the issue was not found' };
  if (build.sha === null) return { sha: null, source: null, version: null, basis: build.why };
  if (delivery === 'change-request') {
    return {
      sha: build.sha,
      source: build.from === 'merge' || build.from === 'landed' ? 'merged' : 'change-request',
      version: null,
      basis: `${build.basis}; this project releases by merging its change requests, so that is the build a verdict counts on, judged at that commit`,
    };
  }
  return {
    sha: build.sha,
    source: 'landed',
    version: null,
    basis: `${build.basis}; this project declares no production environment, so its landing is the build a verdict counts on, judged at that commit`,
  };
}

export function holdingPair(build: string, commit: string): AncestryPair {
  return { commit: build.toLowerCase(), release: commit.toLowerCase() };
}

export async function readHolding(
  projectId: string,
  pairs: readonly AncestryPair[],
  deps?: Pick<JudgedBuildDeps, 'ancestry'>,
): Promise<Map<string, Holding>> {
  return ancestryOf(projectId, pairs, deps);
}

function judgedAgainstOf(
  standing: ReadonlyMap<string, { criteria: readonly StandingCriterion[] }>,
): Map<string, JudgedAgainst[]> {
  const out = new Map<string, JudgedAgainst[]>();
  for (const [issueId, s] of standing) {
    const against = s.criteria.flatMap(({ verdict }) =>
      verdict?.at
        ? [
            {
              kind: verdict.at.kind === 'source' ? 'commit' : verdict.at.kind,
              value: verdict.at.value,
            },
          ]
        : [],
    );
    if (against.length > 0) out.set(issueId.toLowerCase(), against);
  }
  return out;
}

export {
  atMergedHead,
  heldWhereNoneOwed,
  judgedCommit,
  type LandedCriterion,
  otherBuildWhy,
  weighOnLanded,
} from './landed-weighing.js';

import { uuidArray } from '../db/raw-sql.js';

export interface LandedStanding {
  issueId: string;
  owes: boolean;
  criteria: LandedCriterion[];
  live: number;
  passing: number;
}

export type JudgedReader<A> = (
  judged: ReadonlyMap<string, readonly JudgedAgainst[]>,
  judgedOnFor: (issueId: string) => string | null,
) => Promise<ReadonlyMap<string, ReadonlyMap<string, A>>>;

export async function landedStandings(
  issueIds: readonly string[],
  buildOf: (issueId: string) => string,
  viaOf: (issueId: string) => string | null = () => null,
  headOf: (issueId: string) => MergedHead | null = () => null,
  holdersOf?: JudgedReader<Holding>,
  descentOf?: JudgedReader<Carriage>,
  read?: Awaited<ReturnType<typeof standingCriteriaOf>>,
): Promise<LandedStanding[]> {
  const standing = read ?? (await standingCriteriaOf(issueIds));
  const judged = judgedAgainstOf(standing);
  const judgedOnFor = (id: string) => standing.get(id)?.judgedOn ?? null;
  const [holders, descent] = await Promise.all([
    holdersOf ? holdersOf(judged, judgedOnFor) : new Map<string, ReadonlyMap<string, Holding>>(),
    descentOf ? descentOf(judged, judgedOnFor) : new Map<string, ReadonlyMap<string, Carriage>>(),
  ]);
  return issueIds.flatMap((issueId) => {
    const s = standing.get(issueId);
    if (!s) return [];
    const build = buildOf(issueId);
    const key = issueId.toLowerCase();
    const weighed = s.criteria.map((c) =>
      // only the running product shows an observable criterion where production names no commit
      s.released && c.class === 'observable'
        ? weighLiveOnly(c, s.released, issueId)
        : weighOnLanded(
            build,
            c,
            viaOf(issueId),
            headOf(issueId),
            s.judgedOn,
            holders.get(key),
            descent.get(key),
            s.released,
            issueId,
          ),
    );
    return [
      {
        issueId,
        owes: s.owes,
        criteria: s.owes ? weighed : heldWhereNoneOwed(build, s.criteria, s.judgedOn, s.released),
        live: s.criteria.length,
        passing: weighed.filter((c) => c.counts).length,
      },
    ];
  });
}

export async function aheadBuildsOf(
  projectId: string,
  builds: ReadonlyMap<string, LandedBuild>,
): Promise<Map<string, LandedBuild>> {
  const out = new Map(builds);
  const open = [...builds].filter(([, b]) => b.sha !== null && b.from !== 'record');
  if (open.length === 0) return out;
  const standing = await standingCriteriaOf(open.map(([id]) => id));
  const ahead = new Map<string, { landing: string; sha: string }>();
  for (const [issueId, build] of open) {
    const s = standing.get(issueId);
    if (!s?.owes || s.criteria.length === 0 || build.sha === null) continue;
    const at = s.criteria.map(({ verdict }) => {
      if (!verdict || verdict.unverified || !verdictEarns(verdict.verdict)) return null;
      const judged = judgedCommit(verdict, s.judgedOn);
      return 'sha' in judged ? judged.sha : null;
    });
    const one = at[0];
    if (!one || one === build.sha || at.some((sha) => sha !== one)) continue;
    ahead.set(issueId, { landing: build.sha, sha: one });
  }
  if (ahead.size === 0) return out;
  const held = await recordedHolding(
    projectId,
    [...ahead.values()].map((a) => holdingPair(a.landing, a.sha)),
  );
  const unplaced = [...ahead.values()].filter(
    (a) => held.get(pairKey(holdingPair(a.landing, a.sha))) !== true,
  );
  const kept =
    unplaced.length > 0
      ? await persistedCarriage(
          projectId,
          unplaced.map((a) => a.landing),
          unplaced.map((a) => a.sha),
        )
      : new Map<string, Carriage>();
  for (const [issueId, { landing, sha }] of ahead) {
    const holds =
      held.get(pairKey(holdingPair(landing, sha))) === true ||
      kept.get(carriageKey(landing, sha))?.kind === 'descends';
    if (!holds) continue;
    out.set(issueId, {
      sha,
      from: 'ahead',
      basis: `every live criterion passes at \`${short(sha)}\`, which contains the landing its merge names (\`${short(landing)}\`), so a landing recorded at \`${short(sha)}\` counts them`,
    });
  }
  return out;
}
