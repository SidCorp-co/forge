import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  lt,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsPerProject } from '../db/read-memo.js';
import {
  type IssueComplexity,
  type IssueStatus,
  issueLabels,
  issues,
  jobs,
  usageRecords,
} from '../db/schema.js';
import { issueRefNeedsHeldPrefixes, parseIssueRef } from '../lib/issue-ref.js';
import { issueArchiveSide } from './archive.js';
import { buildCreatedByCondition, buildOriginCondition } from './creator.js';
import { issueIdsFound } from './find-port.js';
import { heldIssuePrefixes } from './issue-prefix-read.js';
import { resolveLabelIdsTolerant, resolveModuleIdsTolerant } from './label-service.js';
import { REST_ISSUE_LIST_COLUMNS } from './list-projection.js';
import { holdsOpenHumanQuestion, namedAnswererOf, usageSessionMatch } from './ports.js';
import { matchedSearchFieldsSql } from './search-predicate.js';
import { buildIssueOrderBy, type IssueSort, issueTiebreak } from './sort.js';
import { listIssueStanding, STANDING_LIMIT } from './standing-read.js';
import {
  type AttentionFilter,
  idsAtTier,
  idsMatching,
  issueEtas,
  QUIET_AFTER_MS,
  STANDING_SORT,
  type StandingFacts,
  standingFactsOf,
  type WaitingOnFilter,
} from './standing-filter.js';

/** Every filter the issue list takes; both REST list routes read the same set. */
type IssueListFilters = {
  status?: readonly IssueStatus[] | undefined;
  statusNot?: readonly IssueStatus[] | undefined;
  /** Widens `status` to also match an issue a person owes an answer. */
  orWaitingOnPerson?: boolean | undefined;
  priority?: readonly (typeof issues.$inferSelect)['priority'][] | undefined;
  assigneeId?: string | undefined;
  createdBy?: string | undefined;
  origin?: 'detector' | 'human' | undefined;
  category?: string | undefined;
  complexity?: IssueComplexity | undefined;
  /** A display id or bare sequence number; a key is retrieval, so it reaches archived issues. */
  key?: string | undefined;
  createdAfter?: Date | undefined;
  createdBefore?: Date | undefined;
  updatedAfter?: Date | undefined;
  /**
   * Words the list is narrowed by: the issues the find door's issue filter keeps for them, in its
   * order where no `sort` is sent (ISS-1256), never a substring match of the list's own.
   */
  search?: string | undefined;
  /** Label names or ids; an unknown name is dropped, and none resolving matches nothing. */
  label?: readonly string[] | undefined;
  module?: readonly string[] | undefined;
  includeArchived?: boolean | undefined;
  source?: 'auto' | 'manual' | undefined;
  /** Whom the issue waits on, any of: from the standing read, applied before the page and the counts. */
  waitingOn?: readonly WaitingOnFilter[] | undefined;
  /** What needs a look, any of; see `standing-filter.ts`. */
  attention?: readonly AttentionFilter[] | undefined;
  /** The signed-in person: whom `waitingOn: me` and the `standing` order's first tier mean. */
  viewerId?: string | undefined;
};

type IssueListPage = {
  /** Absent: a `search` list in the find door's order, any other newest first. */
  sort?: IssueSort | typeof STANDING_SORT | undefined;
  limit: number;
  offset: number;
  withBuckets?: boolean | undefined;
};

export interface IssueBuckets {
  /** How many issues sit at each kernel status, under every filter except status and origin. */
  readonly byStatus: Record<string, number>;
  /** Machine-filed issues (a detectorKey), at any status. */
  readonly detector: number;
  /** Drafts a person filed, which is what the Draft tab means. */
  readonly humanDraft: number;
  /** Issues a person owes an answer (an open `human` question), by status, once each. */
  readonly waitingOnPersonByStatus: Record<string, number>;
}

/** The order a page reads in: the sort sent, else the find door's rank of a search, else newest first. */
function orderOf(page: IssueListPage, ranked: readonly string[] | null): SQL[] {
  if (page.sort === STANDING_SORT) return issueTiebreak();
  if (page.sort || !ranked) return buildIssueOrderBy(page.sort ?? 'createdAt:desc');
  if (ranked.length === 0) return issueTiebreak();
  const ids = sql.join(
    ranked.map((id) => sql`${id}`),
    sql`, `,
  );
  return [sql`array_position(ARRAY[${ids}]::uuid[], ${issues.id})`, ...issueTiebreak()];
}

function pageQuery(
  where: SQL | undefined,
  page: IssueListPage,
  search: string | undefined,
  ranked: readonly string[] | null,
  order?: SQL[],
) {
  const columns = search
    ? { ...REST_ISSUE_LIST_COLUMNS, matchedFields: matchedSearchFieldsSql(search) }
    : REST_ISSUE_LIST_COLUMNS;
  return db
    .select(columns)
    .from(issues)
    .where(where)
    .orderBy(...(order ?? orderOf(page, ranked)))
    .limit(page.limit)
    .offset(page.offset);
}

type IssueListRow = Awaited<ReturnType<typeof pageQuery>>[number];

type IssueListAnswer =
  | { ok: true; rows: IssueListRow[]; total: number; buckets: IssueBuckets | null }
  | {
      ok: false;
      field: 'key' | 'orWaitingOnPerson' | 'waitingOn' | 'attention' | 'sort';
      message: string;
    };

const labelledWith = (labelIds: string[]) =>
  exists(
    db
      .select({ one: sql`1` })
      .from(issueLabels)
      .where(and(eq(issueLabels.issueId, issues.id), inArray(issueLabels.labelId, labelIds))),
  );

async function countBuckets(axisFree: SQL[]): Promise<IssueBuckets> {
  const base = and(...axisFree);
  const byStatusOf = (where: SQL | undefined) =>
    db
      .select({ status: issues.status, n: count() })
      .from(issues)
      .where(where)
      .groupBy(issues.status);
  const [rows, marked, [detector] = [{ n: 0 }], [humanDraft] = [{ n: 0 }]] = await Promise.all([
    byStatusOf(base),
    byStatusOf(and(base, holdsOpenHumanQuestion(issues.id))),
    db
      .select({ n: count() })
      .from(issues)
      .where(and(base, buildOriginCondition('detector'))),
    db
      .select({ n: count() })
      .from(issues)
      .where(and(base, eq(issues.status, 'draft'), buildOriginCondition('human'))),
  ]);
  const tally = (rs: Array<{ status: string; n: number }>) =>
    Object.fromEntries(rs.map((r) => [r.status, Number(r.n)]));
  return {
    byStatus: tally(rows),
    detector: Number(detector?.n ?? 0),
    humanDraft: Number(humanDraft?.n ?? 0),
    waitingOnPersonByStatus: tally(marked),
  };
}

const uuidList = (ids: readonly string[]) =>
  sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/** The ids among `ids`, as a condition; none matches nothing. */
const idIn = (ids: readonly string[]): SQL =>
  ids.length > 0 ? sql`${issues.id} = ANY(${uuidList(ids)})` : sql`false`;

/** An unfinished issue nobody has written to for a day. */
const quietSince = (now: Date): SQL =>
  and(
    lt(issues.updatedAt, new Date(now.getTime() - QUIET_AFTER_MS)),
    notInArray(issues.status, [...ISSUE_TERMINAL_STATUSES]),
  ) as SQL;

type StandingRead =
  | { ok: true; facts: Map<string, StandingFacts> }
  | { ok: false; message: string };

/**
 * Every open issue's standing facts, from the one standing read and the forecast's ETAs. A read that
 * hit its row limit is refused by name: a filter over part of the project would list fewer rows than
 * its count claims, silently.
 */
async function standingFactsRead(projectId: string, now: Date): Promise<StandingRead> {
  const [list, etas] = await Promise.all([
    listIssueStanding(projectId, 'open', now, STANDING_LIMIT),
    issueEtas(projectId, now),
  ]);
  if (list.returned < list.counts.open) {
    return {
      ok: false,
      message: `the standing read holds ${list.returned} of the project's ${list.counts.open} open issues (its limit is ${list.limit}), so this filter or order would answer from part of the project. Narrow the request with \`status\` or send neither \`waitingOn\`, \`attention\` nor \`sort=standing\``,
    };
  }
  return {
    ok: true,
    facts: new Map(list.issues.map((r) => [r.id, standingFactsOf(r, etas.get(r.id) ?? null, now)])),
  };
}

/** One page of a project's issues under `filters`, its total, and the status buckets when asked. */
export async function listIssues(
  projectId: string,
  filters: IssueListFilters,
  page: IssueListPage,
): Promise<IssueListAnswer> {
  const conditions: SQL[] = [eq(issues.projectId, projectId)];
  const axisFree: SQL[] = [eq(issues.projectId, projectId)];
  const both = (cond: SQL) => {
    conditions.push(cond);
    axisFree.push(cond);
  };
  const empty: IssueListAnswer = { ok: true, rows: [], total: 0, buckets: null };
  if (filters.orWaitingOnPerson && !filters.status?.length) {
    return {
      ok: false,
      field: 'orWaitingOnPerson',
      message:
        'widens a `status` filter to also match an issue a person owes an answer, and this request names no `status`. Send it with `status`, or send neither',
    };
  }

  for (const side of issueArchiveSide(
    filters.includeArchived === true || filters.key !== undefined,
  ))
    both(side);
  if (filters.source) both(buildOriginCondition(filters.source === 'auto' ? 'detector' : 'human'));
  if (filters.key !== undefined) {
    const parsed = parseIssueRef(
      filters.key,
      issueRefNeedsHeldPrefixes(filters.key) ? await heldIssuePrefixes(projectId) : [],
    );
    if (!parsed.ok) return { ok: false, field: 'key', message: parsed.message };
    both(eq(issues.issSeq, parsed.issSeq));
  }
  const ranked = filters.search ? await issueIdsFound(projectId, filters.search) : null;
  if (ranked) both(ranked.length > 0 ? inArray(issues.id, ranked) : sql`false`);
  if (filters.status?.length) {
    const atStatus = inArray(issues.status, [...filters.status]);
    conditions.push(
      filters.orWaitingOnPerson
        ? (or(atStatus, holdsOpenHumanQuestion(issues.id)) as SQL)
        : atStatus,
    );
  }
  if (filters.statusNot?.length) conditions.push(notInArray(issues.status, [...filters.statusNot]));
  if (filters.priority?.length) both(inArray(issues.priority, [...filters.priority]));
  if (filters.assigneeId) both(eq(issues.assigneeId, filters.assigneeId));
  if (filters.createdBy) both(buildCreatedByCondition(filters.createdBy));
  if (filters.origin) conditions.push(buildOriginCondition(filters.origin));
  if (filters.category) both(eq(issues.category, filters.category));
  if (filters.complexity) both(eq(issues.complexity, filters.complexity));
  if (filters.createdAfter) both(gte(issues.createdAt, filters.createdAfter));
  if (filters.createdBefore) both(lt(issues.createdAt, filters.createdBefore));
  if (filters.updatedAfter) both(gte(issues.updatedAt, filters.updatedAfter));
  for (const [values, resolve] of [
    [filters.label, resolveLabelIdsTolerant],
    [filters.module, resolveModuleIdsTolerant],
  ] as const) {
    if (!values?.length) continue;
    const ids = await resolve(projectId, values);
    if (ids.length === 0) return empty;
    both(labelledWith(ids));
  }

  const now = new Date();
  const waitingOn = filters.waitingOn ?? [];
  const attention = filters.attention ?? [];
  const wantsMe = waitingOn.includes('me');
  if (wantsMe && !filters.viewerId) {
    return {
      ok: false,
      field: 'waitingOn',
      message:
        '`me` is the signed-in person, and this request carries none (a token with no user). Send `person` for any person, or sign in',
    };
  }
  const meCond = filters.viewerId
    ? (sql`${namedAnswererOf(issues.id)} = ${filters.viewerId}` as SQL)
    : null;
  const standingClasses = waitingOn.filter((w): w is Exclude<WaitingOnFilter, 'me'> => w !== 'me');
  const standingFlags = attention.filter(
    (a): a is Exclude<AttentionFilter, 'quiet'> => a !== 'quiet',
  );
  let facts: Map<string, StandingFacts> | null = null;
  if (standingClasses.length > 0 || standingFlags.length > 0 || page.sort === STANDING_SORT) {
    const read = await standingFactsRead(projectId, now);
    if (!read.ok) {
      const field =
        page.sort === STANDING_SORT ? 'sort' : waitingOn.length > 0 ? 'waitingOn' : 'attention';
      return { ok: false, field, message: read.message };
    }
    facts = read.facts;
  }
  if (waitingOn.length > 0) {
    both(
      or(
        ...(wantsMe && meCond ? [meCond] : []),
        ...(facts && standingClasses.length > 0
          ? [idIn(idsMatching(facts, { waiting: standingClasses }))]
          : []),
      ) as SQL,
    );
  }
  if (attention.length > 0) {
    both(
      or(
        ...(facts && standingFlags.length > 0
          ? [idIn(idsMatching(facts, { attention: standingFlags }))]
          : []),
        ...(attention.includes('quiet') ? [quietSince(now)] : []),
      ) as SQL,
    );
  }
  const order: SQL[] | undefined =
    facts && page.sort === STANDING_SORT
      ? [
          sql`CASE WHEN ${meCond ?? sql`false`} THEN 0
            WHEN ${idIn(idsAtTier(facts, 1))} THEN 1
            WHEN ${idIn(idsAtTier(facts, 2))} THEN 2 ELSE 3 END`,
          buildIssueOrderBy('priority:asc')[0] as SQL,
          asc(issues.updatedAt),
          ...issueTiebreak(),
        ]
      : undefined;

  const where = and(...conditions);
  const [[{ n } = { n: 0 }], rows, buckets] = await Promise.all([
    db.select({ n: count() }).from(issues).where(where),
    pageQuery(where, page, filters.search, ranked, order),
    page.withBuckets ? countBuckets(axisFree) : Promise.resolve(null),
  ]);
  return { ok: true, rows, total: Number(n), buckets };
}

/** Each issue's estimated cost: the usage of every session its jobs ran in. */
export async function sumCostByIssue(issueIds: string[]): Promise<Map<string, number>> {
  if (issueIds.length === 0) return new Map();
  const pairs = db
    .selectDistinct({ issueId: jobs.issueId, sessionId: jobs.agentSessionId })
    .from(jobs)
    .where(and(inArray(jobs.issueId, issueIds), isNotNull(jobs.agentSessionId)))
    .as('issue_sessions');
  const rows = await db
    .select({
      issueId: pairs.issueId,
      estimatedCost: sql<number>`coalesce(sum(${usageRecords.estimatedCost}), 0)`.mapWith(Number),
    })
    .from(pairs)
    .innerJoin(usageRecords, usageSessionMatch(sql`= ${pairs.sessionId}::text`))
    .groupBy(pairs.issueId);
  return new Map(rows.map((r) => [r.issueId as string, r.estimatedCost]));
}

export type IssueFailureInfo = {
  failedStep: string;
  failureReason: string | null;
  failureKind: string | null;
  failedAt: string;
};

/** The most recent failed job per issue, in one grouped query. */
export async function latestFailedJobByIssue(
  issueIds: string[],
): Promise<Map<string, IssueFailureInfo>> {
  if (issueIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([jobs.issueId], {
      issueId: jobs.issueId,
      failedStep: jobs.type,
      failureReason: jobs.failureReason,
      failureKind: jobs.failureKind,
      finishedAt: jobs.finishedAt,
    })
    .from(jobs)
    .where(and(inArray(jobs.issueId, issueIds), eq(jobs.status, 'failed'), isNotNull(jobs.issueId)))
    .orderBy(jobs.issueId, desc(jobs.finishedAt));
  return new Map(
    rows
      .filter((r): r is typeof r & { issueId: string } => r.issueId !== null)
      .map((r) => [
        r.issueId,
        {
          failedStep: r.failedStep,
          failureReason: r.failureReason,
          failureKind: r.failureKind,
          failedAt: r.finishedAt?.toISOString() ?? new Date(0).toISOString(),
        },
      ]),
  );
}

/**
 * Every unarchived issue of `projectId` `userId` filed (`created`) or holds (`held`), newest write
 * first as the list sorts `updatedAt:desc`: what the home reads a person's own issues from, every
 * project asked with it in one statement (ISS-1070 r6).
 */
export function ownedIssuesIn(projectId: string, userId: string) {
  return rowsPerProject(
    `ownedIssues:${userId}`,
    projectId,
    (ids) =>
      db
        .select({
          id: issues.id,
          projectId: issues.projectId,
          title: issues.title,
          status: issues.status,
          releaseBatchRunId: issues.releaseBatchRunId,
          updatedAt: issues.updatedAt,
          created: sql<boolean>`coalesce(${buildCreatedByCondition(userId)}, false)`,
          held: sql<boolean>`coalesce(${eq(issues.assigneeId, userId)}, false)`,
        })
        .from(issues)
        .where(
          and(
            inArray(issues.projectId, [...ids]),
            ...issueArchiveSide(false),
            or(buildCreatedByCondition(userId), eq(issues.assigneeId, userId)),
          ),
        )
        .orderBy(...buildIssueOrderBy('updatedAt:desc')),
    (r) => r.projectId,
  );
}
