import { type SQL, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import { idOfParts, memoizedPerId, partsOf } from '../db/read-memo.js';
import { issueCoresOf } from './display-ids.js';
import { leftClosedAfterSql } from './left-closed.js';

/** An undone reopen (first arrival at awaiting_release/closed came straight from reopen) rejected no build: earlier verdicts count again. */
export function reopenedAtOf(
  executor: Pick<Tx, 'execute'>,
  issueIds: readonly string[],
  asReturned: readonly string[] = [],
): Promise<Map<string, Date>> {
  return reopenedMovesOf(executor, issueIds, asReturned).then(
    (m) => new Map([...m].map(([id, r]) => [id, r.at])),
  );
}

export interface ReopenedMoves {
  at: Date;
  closes: readonly Date[];
}

export function reopenedMovesOf(
  executor: Pick<Tx, 'execute'>,
  issueIds: readonly string[],
  asReturned: readonly string[] = [],
): Promise<Map<string, ReopenedMoves>> {
  if (executor !== db) return reopenedAtRead(executor, issueIds, asReturned);
  return memoizedPerId(`reopenedAt:${[...asReturned].sort().join(',')}`, issueIds, (some) =>
    reopenedAtRead(db, some, asReturned),
  );
}

async function reopenedAtRead(
  executor: Pick<Tx, 'execute'>,
  issueIds: readonly string[],
  asReturned: readonly string[],
): Promise<Map<string, ReopenedMoves>> {
  if (issueIds.length === 0) return new Map();
  const returned =
    asReturned.length === 0 ? sql`false` : sql`t.entity_id = ANY(${uuidArray(asReturned)})`;
  const rows = (await executor.execute(sql`
    SELECT t.entity_id, max(t.created_at) AS at,
           to_json(ARRAY(SELECT c.created_at FROM kernel_transitions c
                  WHERE c.entity = 'issue' AND c.entity_id = t.entity_id AND c.to_status = 'closed'
                  ORDER BY c.created_at ASC)) AS closes
      FROM kernel_transitions t
     WHERE t.entity = 'issue'
       AND t.to_status = 'reopen'
       AND t.entity_id = ANY(${uuidArray(issueIds)})
       AND NOT COALESCE((
             SELECT u.from_status = 'reopen' FROM kernel_transitions u
              WHERE u.entity = 'issue' AND u.entity_id = t.entity_id
                AND u.to_status IN ('awaiting_release', 'closed')
                AND u.created_at > t.created_at
              ORDER BY u.created_at, u.id LIMIT 1),
           ${returned})
     GROUP BY t.entity_id`)) as unknown as Array<{
    entity_id: string;
    at: Date | string;
    closes: string[] | string;
  }>;
  const list = (c: string[] | string): string[] => (typeof c === 'string' ? JSON.parse(c) : c);
  return new Map(
    [...rows].map((r) => [
      r.entity_id,
      { at: new Date(r.at), closes: list(r.closes).map((c) => new Date(c)) },
    ]),
  );
}

/** A reopen voids only a criterion whose newest verdict was not a pass; a pass stands across it. */
export function voidedUpTo(
  newestFirst: ReadonlyArray<{ verdict: string | null; at: Date | string | null }>,
  reopenedAt: Date | null | undefined,
): Date | null {
  if (!reopenedAt) return null;
  const until = reopenedAt.getTime();
  const atReopen = newestFirst.find((v) => v.at !== null && new Date(v.at).getTime() <= until);
  return atReopen?.verdict === 'pass' ? null : reopenedAt;
}

export function holdingReleaseRunsSql(issueId: SQL, projectId: SQL): SQL {
  return sql`
    SELECT r.id, r.release_version, r.release_released_at FROM pipeline_runs r
     WHERE r.project_id = ${projectId}
       AND r.release_version IS NOT NULL
       AND r.release_released_at IS NOT NULL
       AND ${holdsWorkSql(issueId)}`;
}

type RosterKey = 'issueIds' | 'rosterUnclosed' | 'rosterClosed' | 'rosterSuperseded';

const listedSql = (key: RosterKey, issueId: SQL) =>
  sql`(r.release_roster -> ${sql.raw(`'${key}'`)}) @> to_jsonb(${issueId}::text)`;

export function residueUnchangedSql(issueId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM issues ri
     WHERE ri.id = ${issueId}::uuid AND ri.merged_at IS NOT NULL AND ri.merged_at <= r.created_at
       AND NOT EXISTS (SELECT 1 FROM kernel_transitions o
                        WHERE o.entity = 'issue' AND o.entity_id = ri.id
                          AND o.to_status = 'reopen' AND o.created_at > r.created_at))`;
}

function residueClosedByHolderSql(issueId: SQL): SQL {
  return sql`(CASE WHEN ${listedSql('rosterUnclosed', issueId)} THEN ${residueUnchangedSql(issueId)}
      AND coalesce((SELECT c.from_status = 'awaiting_release' AND c.created_at > r.created_at
                      FROM kernel_transitions c
                     WHERE c.entity = 'issue' AND c.entity_id = ${issueId}::uuid AND c.to_status = 'closed'
                     ORDER BY c.created_at DESC, c.id DESC LIMIT 1), false)
      AND EXISTS (SELECT 1 FROM issues ci WHERE ci.id = ${issueId}::uuid AND ci.status = 'closed')
    ELSE false END)`;
}

function holdsWorkSql(issueId: SQL): SQL {
  const listed = (key: RosterKey) => listedSql(key, issueId);
  return sql`((${listed('issueIds')} AND (NOT ${listed('rosterUnclosed')} OR ${residueClosedByHolderSql(issueId)})) OR ${listed('rosterClosed')})
       AND NOT ${listed('rosterSuperseded')}
       AND NOT ${leftClosedAfterSql(issueId, sql`r.release_released_at`)}`;
}

export function releaseRunsHoldingSql(issueIds: readonly string[], projectId: SQL): SQL {
  const named = (key: string) => sql`
    SELECT jsonb_array_elements_text(r.release_roster -> ${key})
     WHERE jsonb_typeof(r.release_roster -> ${key}) = 'array'
    UNION ALL
    SELECT r.release_roster ->> ${key} WHERE jsonb_typeof(r.release_roster -> ${key}) = 'string'`;
  return sql`
    WITH named AS MATERIALIZED (
      SELECT DISTINCT a.issue_id, r.id
        FROM pipeline_runs r
        CROSS JOIN LATERAL (${named('issueIds')} UNION ALL ${named('rosterClosed')}) AS n(issue_id)
        JOIN unnest(${sql.param([...issueIds])}::text[]) AS a(issue_id) ON a.issue_id = n.issue_id
       WHERE r.project_id = ${projectId}
         AND r.release_version IS NOT NULL
         AND r.release_released_at IS NOT NULL)
    SELECT h.issue_id, r.project_id, r.id, r.release_version, r.release_released_at
      FROM named h JOIN pipeline_runs r ON r.id = h.id
     WHERE ${holdsWorkSql(sql`h.issue_id`)}`;
}

export function releasedSql(issueId: SQL, projectId: SQL): SQL {
  return sql`EXISTS (${holdingReleaseRunsSql(issueId, projectId)})`;
}

/** An issue closed again after the reopen stays withdrawn: closing says criteria met in scope, never that a release shipped it. */
export async function shipsWithdrawnOf(
  executor: Pick<Tx, 'execute'>,
  issueIds: readonly string[],
): Promise<Set<string>> {
  if (issueIds.length === 0) return new Set();
  const rows = (await executor.execute(sql`
    SELECT DISTINCT t.entity_id::text AS issue_id
      FROM kernel_transitions t
      JOIN issues i ON i.id = t.entity_id
     WHERE t.entity = 'issue'
       AND t.from_status = 'closed'
       AND t.entity_id = ANY(${uuidArray(issueIds)})
       AND NOT ${releasedSql(sql`i.id`, sql`i.project_id`)}`)) as unknown as Array<{
    issue_id: string;
  }>;
  return new Set([...rows].map((r) => r.issue_id));
}

export async function arrivedAfterOf(
  executor: Pick<Tx, 'execute'>,
  issueIds: readonly string[],
  status: string,
  at: Date,
): Promise<Set<string>> {
  if (issueIds.length === 0) return new Set();
  const atIso = at.toISOString();
  const rows = (await executor.execute(sql`
    SELECT k.entity_id::text AS issue_id
      FROM kernel_transitions k
     WHERE k.entity = 'issue'
       AND k.to_status = ${status}
       AND k.created_at > ${atIso}
       AND k.entity_id = ANY(${uuidArray(issueIds)})
       AND (SELECT p.to_status FROM kernel_transitions p
             WHERE p.entity = 'issue' AND p.entity_id = k.entity_id AND p.created_at <= ${atIso}
             ORDER BY p.created_at DESC LIMIT 1) IS DISTINCT FROM ${status}
     GROUP BY k.entity_id`)) as unknown as Array<{ issue_id: string }>;
  return new Set([...rows].map((r) => r.issue_id));
}

export async function arrivedSinceWithoutReopen(
  asks: readonly { issueId: string; status: string; at: Date }[],
): Promise<Set<string>> {
  const keyed = new Map(asks.map((a) => [idOfParts(a.issueId, a.status, a.at.toISOString()), a]));
  const read = await memoizedPerId('arrivedSince', [...keyed.keys()], arrivedSinceRead);
  return new Set([...read.keys()].flatMap((k) => keyed.get(k)?.issueId ?? []));
}

async function arrivedSinceRead(keys: readonly string[]): Promise<Map<string, true>> {
  const values = sql.join(
    keys.map((k) => {
      const [issueId, status, at] = partsOf(k);
      return sql`(${k}, ${issueId}::uuid, ${status}, ${at}::timestamptz)`;
    }),
    sql`, `,
  );
  const rows = (await db.execute(sql`
    SELECT a.key FROM (VALUES ${values}) AS a(key, issue_id, status, at)
     WHERE EXISTS (
             SELECT 1 FROM kernel_transitions k
              WHERE k.entity = 'issue' AND k.entity_id = a.issue_id
                AND k.to_status = a.status AND k.created_at > a.at
                AND (SELECT p.to_status FROM kernel_transitions p
                      WHERE p.entity = 'issue' AND p.entity_id = a.issue_id AND p.created_at <= a.at
                      ORDER BY p.created_at DESC LIMIT 1) IS DISTINCT FROM a.status)
       AND NOT EXISTS (
             SELECT 1 FROM kernel_transitions r
              WHERE r.entity = 'issue' AND r.entity_id = a.issue_id
                AND r.to_status = 'reopen' AND r.created_at > a.at)`)) as unknown as Array<{
    key: string;
  }>;
  return new Map(rows.map((r) => [r.key, true]));
}

interface ReleaseClaimSpan {
  openedAt: Date | null;
  releasedAt: Date | null;
}

export interface IssueRounds {
  reopenedAt: Date | null;
  closedAt: readonly Date[];
  merged: { at: Date | null };
}

async function mergedAtOf(
  executor: Pick<Tx, 'execute'>,
  issueIds: readonly string[],
): Promise<Map<string, Date | null>> {
  if (executor !== db) return mergedAtRead(executor, issueIds);
  const cores = await issueCoresOf(issueIds);
  return new Map([...cores].map(([id, c]) => [id, c.mergedAt]));
}

async function mergedAtRead(
  executor: Pick<Tx, 'execute'>,
  issueIds: readonly string[],
): Promise<Map<string, Date | null>> {
  const marks = (await executor.execute(sql`
    SELECT id::text AS id, merged_at AS at FROM issues
     WHERE id = ANY(${uuidArray(issueIds)})`)) as unknown as Array<{
    id: string;
    at: Date | string | null;
  }>;
  return new Map([...marks].map((m) => [m.id, m.at === null ? null : new Date(m.at)]));
}

export async function reopenedRoundsOf(
  executor: Pick<Tx, 'execute'>,
  issueIds: readonly string[],
): Promise<Map<string, IssueRounds>> {
  const reopened = await reopenedMovesOf(executor, issueIds);
  const ids = [...reopened.keys()];
  if (ids.length === 0) return new Map();
  const markedAt = await mergedAtOf(executor, ids);
  return new Map(
    [...reopened].map(([id, r]) => [
      id,
      { reopenedAt: r.at, closedAt: [...r.closes], merged: { at: markedAt.get(id) ?? null } },
    ]),
  );
}

function claimedAt(p: ReleaseClaimSpan, i: Pick<IssueRounds, 'closedAt'>): Date | null {
  const cut = p.openedAt;
  if (cut === null) return null;
  const close = p.releasedAt === null ? undefined : i.closedAt.find((at) => at >= cut);
  return close ?? cut;
}

/** A reopen whose mark still predates the claim changed nothing the release shipped; a later mark means a later round it did not. */
export function reworkedSince(p: ReleaseClaimSpan, i: IssueRounds): boolean {
  const claimed = claimedAt(p, i);
  if (claimed === null || i.reopenedAt === null || i.reopenedAt <= claimed) return false;
  return i.merged.at === null || i.merged.at > claimed;
}
