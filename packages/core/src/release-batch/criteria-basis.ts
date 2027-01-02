// A criterion is earned at the landing where a promotion or release-only production keeps the change out of what is served; else at what is served.

import { judgedOnOf } from '@forge/contracts/delivery-policy';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerItem } from '../db/read-memo.js';
import { issueCoresOf, standingCriteriaOf, waitingForReleaseSql } from '../issues/index.js';
import { sameIdentity } from '../messaging/verdict-identity.js';
import { type ReleasePath, readReleasePath } from '../project-config/index.js';
import { type LandedCriterion, landedBuildsOf, landedStandings } from './landed-build.js';
import {
  earlierCarriageOf,
  holdsOnBuilds,
  type JudgedAgainst,
  type LandingHoldsRead,
  landedBuildHolds,
  laterHoldersOf,
} from './landed-build-holds.js';
import { servedCommitUnnamed } from './released-line.js';
import { readServingNow, type ServingReading } from './serving-reading.js';
import { releasesAt, type ShippedRelease } from './shipped-releases.js';

export type LandingReason = 'promotion' | 'release-only';

export type ServingReason = 'judged-on' | 'landing-reaches' | 'no-production';

export type ProductionDeployment = 'on-land' | 'on-request' | 'provider' | 'external';

export type CriteriaBasis =
  | { kind: 'serving'; why: ServingReason; judgedOn: string | null }
  | {
      kind: 'landing';
      why: LandingReason;
      landsOn: string;
      deploysFrom: string;
      byRecord: boolean;
      deployment: ProductionDeployment | null;
    }
  | { kind: 'unread'; why: string };

export type ProductionMoves = 'releases' | 'lands' | 'unread' | 'none';

/** Forge deploys production only by a release, but a door outside Forge may deploy it on every push and the declaration never says which, so production's reading answers. */
export function basisOfPath(path: ReleasePath, moves: ProductionMoves): CriteriaBasis {
  const { crossing, production, defaultBranch } = path;
  if (crossing) {
    return {
      kind: 'landing',
      why: 'promotion',
      landsOn: defaultBranch ?? crossing.from,
      deploysFrom: crossing.to,
      byRecord: false,
      deployment: null,
    };
  }
  const judgedOn = judgedOnOf(path.document.delivery);
  if (judgedOn !== null) return { kind: 'serving', why: 'judged-on', judgedOn };
  if (!production) return { kind: 'serving', why: 'no-production', judgedOn: null };
  const byRecord = servedCommitUnnamed(production) !== null;
  if (!(moves === 'releases' || (byRecord && moves === 'unread'))) {
    return { kind: 'serving', why: 'landing-reaches', judgedOn: null };
  }
  const declared = production.declaration.deployment;
  const deploysFrom = production.declaration.deploysFrom ?? defaultBranch ?? production.name;
  return {
    kind: 'landing',
    why: 'release-only',
    landsOn: defaultBranch ?? deploysFrom,
    deploysFrom,
    byRecord,
    deployment: 'trigger' in declared ? declared.trigger : 'external',
  };
}

/** Whether a waiting issue's landing is in what is served is that issue's own question, read by ancestry where weighed, never inferred from when it landed. */
async function productionMoves(
  projectId: string,
  reading: ServingReading | null,
): Promise<ProductionMoves> {
  if (reading === null) return 'none';
  if (reading.kind !== 'serving' || reading.served.length === 0) return 'unread';
  const served = [...new Set(reading.served.map((s) => s.commit.toLowerCase()))].sort();
  const asked: MovesAsked = { projectId, served, id: `${projectId}:${JSON.stringify(served)}` };
  const held = await memoizedPerItem('productionMoves', [asked], (a) => a.id, movesRead);
  return held.get(asked.id) ?? 'lands';
}

interface MovesAsked {
  projectId: string;
  served: readonly string[];
  id: string;
}

async function movesRead(items: readonly MovesAsked[]): Promise<Map<string, ProductionMoves>> {
  const rows = await db.execute<{ id: string; waits: boolean; shipped: string[] }>(sql`
    WITH asked AS (
      SELECT a.id, a.project_id
        FROM unnest(${sql.param(items.map((i) => i.id))}::text[],
                    ${sql.param(items.map((i) => i.projectId))}::uuid[])
             AS a(id, project_id)
    )
    SELECT a.id,
           EXISTS (SELECT 1 FROM issues i
                    WHERE i.project_id = a.project_id AND ${waitingForReleaseSql(sql`i`)}) AS waits,
           COALESCE((SELECT array_agg(DISTINCT r.metadata -> 'finish' ->> 'commit')
                       FROM pipeline_runs r
                      WHERE r.project_id = a.project_id
                        AND r.metadata ->> 'source' = 'release-batch'
                        AND r.metadata -> 'finish' ->> 'state' = 'finished'
                        AND r.release_released_at IS NOT NULL
                        AND r.metadata -> 'finish' ->> 'commit' IS NOT NULL),
                    '{}'::text[]) AS shipped
      FROM asked a
  `);
  const servedOf = new Map(items.map((i) => [i.id, i.served]));
  return new Map(
    [...rows].map((row): [string, ProductionMoves] => {
      const byRelease = (served: string) =>
        row.shipped.some((c) => sameIdentity(c, served, { abbreviating: true }));
      const onlyReleased = (servedOf.get(row.id) ?? []).every(byRelease);
      return [row.id, row.waits && onlyReleased ? 'releases' : 'lands'];
    }),
  );
}

export async function criteriaBasisOf(
  projectId: string,
  serving?: ServingReading | null,
): Promise<CriteriaBasis> {
  const read = await readReleasePath(projectId);
  if (!read.ok) return { kind: 'unread', why: read.reason };
  const { crossing, production, document } = read.path;
  if (crossing || !production || judgedOnOf(document.delivery) !== null) {
    return basisOfPath(read.path, 'none');
  }
  const reading = serving === undefined ? await readServingNow(projectId) : serving;
  return basisOfPath(read.path, await productionMoves(projectId, reading));
}

export function landingWhere(basis: Extract<CriteriaBasis, { kind: 'landing' }>): string {
  if (basis.why === 'promotion') {
    return `this project's work lands on \`${basis.landsOn}\` and production deploys \`${basis.deploysFrom}\` through a promotion`;
  }
  const seen = basis.byRecord
    ? 'it names no commit it serves, and the release its record says is live cannot hold a change that has not shipped'
    : 'it serves only what its releases shipped while a change waits';
  const how =
    basis.deployment === 'external' ? 'deployed outside Forge' : `\`${basis.deployment}\``;
  return `this project's production is deployed only by a release (${how}: ${seen}), and no environment it judges a change on (\`delivery.judgedOn\`) serves the change before that release, so what production serves cannot hold it`;
}

export function servingWhere(judgedOn: string | null, named?: string): string {
  const what = named === undefined ? '' : ` (${named})`;
  return judgedOn === null
    ? `it is weighed at what this project's production serves${what}, as on a project whose landings reach production before their release`
    : `it is weighed at what \`${judgedOn}\` serves${what}, the environment this project judges a change on before its release (\`delivery.judgedOn\`)`;
}

export function servedNamed(
  serving: ServingReading,
  releases: readonly ShippedRelease[],
): string | undefined {
  if (serving.kind !== 'serving' || serving.served.length === 0) return undefined;
  const said = serving.served.map((s) => {
    const shipped = releasesAt(s.commit, releases).at(-1);
    return shipped ? `the commit release ${shipped.version} shipped` : 'a commit no release names';
  });
  return [...new Set(said)].join(' and ');
}

export async function coverageLandingHolds(
  projectId: string,
  issueIds: readonly string[],
  judged: ReadonlyMap<string, readonly JudgedAgainst[]> = new Map(),
): Promise<LandingHoldsRead | null> {
  const [delivered, basis] = await Promise.all([
    landedBuildHolds(projectId, issueIds, judged),
    criteriaBasisOf(projectId),
  ]);
  if (delivered) return delivered;
  if (basis.kind !== 'landing') return null;
  const builds = await landedBuildsOf(issueIds);
  return {
    ...(await holdsOnBuilds(projectId, builds, judged)),
    promoted: true,
    ...(basis.byRecord ? { byRecord: true as const } : {}),
  };
}

export async function servedLandingHolds(
  projectId: string,
  issueIds: readonly string[],
  judged: ReadonlyMap<string, readonly JudgedAgainst[]> = new Map(),
): Promise<LandingHoldsRead['landed']> {
  if (issueIds.length === 0) return new Map();
  const builds = await landedBuildsOf(issueIds);
  return (await holdsOnBuilds(projectId, builds, judged)).landed;
}

export interface LandingCriteriaReport {
  issueId: string;
  landing: string | null;
  /** `liveOnly`: only the running product shows it, so a verdict at the landing never earns it. */
  unearned: Array<{ criterion: number; why: string; liveOnly?: true }>;
  afterRelease: Array<{ criterion: number; why: string }>;
  /** `own`: a closed issue landed outside git, whose pass counts on its own record (ISS-2276 c9). */
  counted: Array<{
    criterion: number;
    at: string;
    carried?: string;
    release?: string;
    own?: true;
  }>;
  closed?: true;
}

export async function landingCriteriaReports(
  projectId: string,
  issueIds: readonly string[],
): Promise<LandingCriteriaReport[]> {
  if (issueIds.length === 0) return [];
  const [builds, verdicts, cores] = await Promise.all([
    landedBuildsOf(issueIds),
    standingCriteriaOf(issueIds),
    issueCoresOf(issueIds.map((id) => id.toLowerCase())),
  ]);
  const buildOf = (id: string) => builds.get(id.toLowerCase());
  const closedOf = (id: string) =>
    cores.get(id.toLowerCase())?.status === 'closed' ? { closed: true as const } : {};
  const standings = await landedStandings(
    issueIds,
    (id) => buildOf(id)?.sha ?? '',
    (id) => {
      const b = buildOf(id);
      return b?.sha ? (b.via ?? null) : null;
    },
    (id) => {
      const b = buildOf(id);
      return b?.sha ? (b.head ?? null) : null;
    },
    (judged, judgedOnFor) => laterHoldersOf(projectId, builds, judged, judgedOnFor),
    (judged, judgedOnFor) => earlierCarriageOf(projectId, builds, judged, judgedOnFor),
    verdicts,
  );
  const byId = new Map(standings.map((s) => [s.issueId, s]));
  return issueIds.map((issueId) => {
    const build = buildOf(issueId);
    const standing = byId.get(issueId);
    const criteria = standing?.criteria ?? [];
    if (!build || build.sha === null) {
      // No landing commit, so nothing a verdict names can be weighed: every owed criterion is unearned,
      // but a closed issue landed outside git ships on its own record and its passes count there (ISS-2276 c9)
      const why = build?.why ?? 'nothing says where it landed';
      const core = cores.get(issueId.toLowerCase());
      const own = core?.status === 'closed' && core.landedOutsideGit;
      const owed = standing?.owes ? criteria : [];
      const newest = new Map(
        (verdicts.get(issueId)?.criteria ?? []).map((c) => [c.criterion, c.verdict?.verdict]),
      );
      const passed = (c: LandedCriterion) => own && newest.get(c.criterion) === 'pass';
      return {
        issueId,
        landing: null,
        unearned: owed.flatMap((c) => (passed(c) ? [] : [{ criterion: c.criterion, why }])),
        afterRelease: [],
        counted: owed.flatMap((c) =>
          passed(c) ? [{ criterion: c.criterion, at: '', own: true as const }] : [],
        ),
        ...closedOf(issueId),
      };
    }
    const short = (c: LandedCriterion) =>
      c.counts
        ? []
        : [
            {
              criterion: c.criterion,
              why: c.why,
              after: c.afterRelease === true,
              ...(c.liveOnly ? { liveOnly: true as const } : {}),
            },
          ];
    const owing = criteria.flatMap(short);
    return {
      issueId,
      landing: build.sha,
      unearned: owing.flatMap(({ after, ...c }) => (after ? [] : [c])),
      afterRelease: owing.flatMap(({ after, ...c }) => (after ? [c] : [])),
      counted: criteria.flatMap((c) =>
        c.counts
          ? [
              {
                criterion: c.criterion,
                at: c.at,
                ...(c.carried ? { carried: c.carried } : {}),
                ...(c.release ? { release: c.release } : {}),
              },
            ]
          : [],
      ),
      ...closedOf(issueId),
    };
  });
}
