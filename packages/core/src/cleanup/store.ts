// The cleanup ledger's rows (REQ-79): this module is the only writer of `change_impacts`,
// `delivery_debts` and `cleanup_reports`. Pure decisions are `rules.ts`'.

import type {
  CarryDebtRequest,
  CleanupReportRequest,
  CleanupReportView,
  DebtEvidenceView,
  DebtItem,
  DebtView,
  Impact,
  ImpactView,
} from '@forge/contracts/cleanup';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { issues, users } from '../db/schema.js';
import {
  changeImpacts,
  cleanupReports,
  deliveryDebtEvidence,
  deliveryDebts,
} from '../db/schema-cleanup.js';
import { issueDisplayIds } from '../issues/index.js';
import { type LastReport, type OpenDebt, type RatedIssue, repeatsAmong } from './rules.js';

export async function insertImpact(
  tx: Tx,
  row: {
    projectId: string;
    issueId: string;
    impact: Impact;
    commit: string | null;
    ratedBy: string | null;
  },
): Promise<ImpactView> {
  const [r] = await tx
    .insert(changeImpacts)
    .values({
      projectId: row.projectId,
      issueId: row.issueId,
      type: row.impact.type,
      rating: row.impact.rating,
      reason: row.impact.reason,
      commitSha: row.commit,
      ratedBy: row.ratedBy,
    })
    .returning();
  if (!r) throw new Error('change_impacts: insert returned no row');
  return impactView(r);
}

function impactView(r: typeof changeImpacts.$inferSelect): ImpactView {
  return {
    id: r.id,
    issueId: r.issueId,
    type: r.type,
    rating: r.rating,
    reason: r.reason,
    commit: r.commitSha,
    ratedBy: r.ratedBy,
    ratedAt: r.createdAt.toISOString(),
  };
}

/** Every rating of an issue, newest first: the first is its current one. */
export async function issueImpacts(issueId: string): Promise<ImpactView[]> {
  const rows = await db
    .select()
    .from(changeImpacts)
    .where(eq(changeImpacts.issueId, issueId))
    .orderBy(desc(changeImpacts.createdAt), desc(changeImpacts.id));
  return rows.map(impactView);
}

export async function insertDebts(
  tx: Tx,
  rows: {
    projectId: string;
    issueId: string | null;
    items: readonly DebtItem[];
    recordedBy: string | null;
  },
): Promise<string[]> {
  if (rows.items.length === 0) return [];
  const written = await tx
    .insert(deliveryDebts)
    .values(
      rows.items.map((d) => ({
        projectId: rows.projectId,
        issueId: rows.issueId,
        kind: d.kind,
        checkName: d.check ?? null,
        location: d.where,
        detail: d.detail,
        impactType: d.impact.type,
        impactRating: d.impact.rating,
        impactReason: d.impact.reason,
        recordedBy: rows.recordedBy,
      })),
    )
    .returning({ id: deliveryDebts.id });
  return written.map((w) => w.id);
}

/** Whether the project already holds an open debt of this kind for this check at this place. */
export async function openDebtStands(
  tx: Tx,
  key: { projectId: string; kind: DebtItem['kind']; check: string; where: string },
): Promise<boolean> {
  const [row] = await tx
    .select({ id: deliveryDebts.id })
    .from(deliveryDebts)
    .where(
      and(
        eq(deliveryDebts.projectId, key.projectId),
        eq(deliveryDebts.kind, key.kind),
        eq(deliveryDebts.checkName, key.check),
        eq(deliveryDebts.location, key.where),
        isNull(deliveryDebts.clearedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The project's open debt, oldest first, for a report to be checked against. */
export async function openDebts(
  executor: Pick<Tx, 'select'>,
  projectId: string,
): Promise<OpenDebt[]> {
  const rows = await executor
    .select({
      id: deliveryDebts.id,
      kind: deliveryDebts.kind,
      where: deliveryDebts.location,
      rating: deliveryDebts.impactRating,
      carriedAt: deliveryDebts.carriedAt,
    })
    .from(deliveryDebts)
    .where(and(eq(deliveryDebts.projectId, projectId), isNull(deliveryDebts.clearedAt)))
    .orderBy(asc(deliveryDebts.createdAt));
  return rows.map(({ carriedAt, ...r }) => ({ ...r, carried: carriedAt !== null }));
}

/**
 * Carry an open debt under its priced amnesty, or with `carry` null stop carrying it (REQ-79 BC-10).
 * Answers whether an open debt of the project was written; a cleared or unknown one is not.
 */
export async function setCarried(args: {
  projectId: string;
  debtId: string;
  carry: CarryDebtRequest | null;
  by: string;
}): Promise<boolean> {
  const { carry } = args;
  const written = await db
    .update(deliveryDebts)
    .set({
      carriedTrades: carry?.trades ?? null,
      carriedCosts: carry?.costs ?? null,
      carriedEndsWhen: carry?.endsWhen ?? null,
      carriedBy: carry ? args.by : null,
      carriedAt: carry ? sql`now()` : null,
    })
    .where(
      and(
        eq(deliveryDebts.id, args.debtId),
        eq(deliveryDebts.projectId, args.projectId),
        isNull(deliveryDebts.clearedAt),
      ),
    )
    .returning({ id: deliveryDebts.id });
  return written.length > 0;
}

/**
 * Keep evidence on an open debt of the project, in the name of who gave it (ISS-839). Answers whether
 * an open debt was found to keep it on; a cleared or unknown one is not.
 */
export async function insertEvidence(args: {
  projectId: string;
  debtId: string;
  evidence: string;
  by: string;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [open] = await tx
      .select({ id: deliveryDebts.id })
      .from(deliveryDebts)
      .where(
        and(
          eq(deliveryDebts.id, args.debtId),
          eq(deliveryDebts.projectId, args.projectId),
          isNull(deliveryDebts.clearedAt),
        ),
      )
      .for('update')
      .limit(1);
    if (!open) return false;
    await tx.insert(deliveryDebtEvidence).values({
      debtId: args.debtId,
      projectId: args.projectId,
      evidence: args.evidence,
      recordedBy: args.by,
    });
    return true;
  });
}

/**
 * Carry the open debt `repeatId` onto the open debt `debtId` it repeats (ISS-2345): the repeat's words,
 * and any `evidence` given with it, are kept on `debtId` in the name of who carried it, and the repeat
 * leaves the ledger, cleared with how and no report. Answers which of the two is not an open debt of
 * the project, or null once carried.
 */
export async function carryRepeat(args: {
  projectId: string;
  debtId: string;
  repeatId: string;
  evidence: string | undefined;
  by: string;
}): Promise<'debt' | 'repeat' | null> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: deliveryDebts.id,
        kind: deliveryDebts.kind,
        check: deliveryDebts.checkName,
        where: deliveryDebts.location,
        detail: deliveryDebts.detail,
        at: deliveryDebts.createdAt,
      })
      .from(deliveryDebts)
      .where(
        and(
          inArray(deliveryDebts.id, [args.debtId, args.repeatId]),
          eq(deliveryDebts.projectId, args.projectId),
          isNull(deliveryDebts.clearedAt),
        ),
      )
      .orderBy(asc(deliveryDebts.id))
      .for('update');
    if (!rows.some((r) => r.id === args.debtId)) return 'debt';
    const repeat = rows.find((r) => r.id === args.repeatId);
    if (!repeat) return 'repeat';
    const words = `Repeat ${repeat.id}, filed ${repeat.at.toISOString().slice(0, 10)} [${repeat.kind}${repeat.check ? ` ${repeat.check}` : ''}] at ${repeat.where}: ${repeat.detail}`;
    await tx.insert(deliveryDebtEvidence).values(
      [words, ...(args.evidence ? [args.evidence] : [])].map((evidence) => ({
        debtId: args.debtId,
        projectId: args.projectId,
        evidence,
        recordedBy: args.by,
      })),
    );
    await tx
      .update(deliveryDebts)
      .set({ clearedHow: `carried onto ${args.debtId} as a repeat`, clearedAt: sql`now()` })
      .where(eq(deliveryDebts.id, args.repeatId));
    return null;
  });
}

/** Each debt's evidence, oldest first, among `debtIds`. */
async function evidenceOf(debtIds: readonly string[]): Promise<Map<string, DebtEvidenceView[]>> {
  const out = new Map<string, DebtEvidenceView[]>();
  if (debtIds.length === 0) return out;
  const rows = await db
    .select()
    .from(deliveryDebtEvidence)
    .where(inArray(deliveryDebtEvidence.debtId, [...debtIds]))
    .orderBy(asc(deliveryDebtEvidence.createdAt), asc(deliveryDebtEvidence.id));
  for (const r of rows) {
    const list = out.get(r.debtId) ?? [];
    list.push({ evidence: r.evidence, by: r.recordedBy, at: r.createdAt.toISOString() });
    out.set(r.debtId, list);
  }
  return out;
}

/** The names the given users go by, falling back to their email; an unknown id is left out. */
export async function userNames(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, displayName: users.displayName, email: users.email })
    .from(users)
    .where(inArray(users.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.displayName?.trim() || r.email]));
}

/**
 * The project's debts, newest first: every open one, since a cleanup report must name each
 * (`openDebts`) and open debt is bounded by work, and at most `clearedLimit` of those cleared.
 */
export async function readDebts(
  projectId: string,
  clearedLimit = 200,
): Promise<{ open: DebtView[]; cleared: DebtView[] }> {
  const read = (cleared: boolean) =>
    db
      .select()
      .from(deliveryDebts)
      .where(
        and(
          eq(deliveryDebts.projectId, projectId),
          cleared ? isNotNull(deliveryDebts.clearedAt) : isNull(deliveryDebts.clearedAt),
        ),
      )
      .orderBy(desc(deliveryDebts.createdAt));
  const [open, cleared] = await Promise.all([read(false), read(true).limit(clearedLimit)]);
  const ids = [...open, ...cleared].flatMap((r) => (r.issueId ? [r.issueId] : []));
  const keys = ids.length ? await issueDisplayIds([...new Set(ids)]) : new Map<string, string>();
  const evidence = await evidenceOf([...open, ...cleared].map((r) => r.id));
  const repeats = repeatsAmong([...open].reverse().map((r) => ({ id: r.id, where: r.location })));
  const view = (r: typeof deliveryDebts.$inferSelect): DebtView => ({
    id: r.id,
    issueId: r.issueId,
    issueKey: r.issueId ? (keys.get(r.issueId) ?? null) : null,
    kind: r.kind,
    check: r.checkName,
    where: r.location,
    detail: r.detail,
    impact: { type: r.impactType, rating: r.impactRating, reason: r.impactReason },
    recordedBy: r.recordedBy,
    recordedAt: r.createdAt.toISOString(),
    cleared:
      r.clearedAt && r.clearedHow
        ? { reportId: r.clearedReportId, how: r.clearedHow, at: r.clearedAt.toISOString() }
        : null,
    repeatOf: r.clearedAt ? null : (repeats.get(r.id) ?? null),
    carried:
      r.carriedAt && r.carriedTrades && r.carriedCosts && r.carriedEndsWhen
        ? {
            trades: r.carriedTrades,
            costs: r.carriedCosts,
            endsWhen: r.carriedEndsWhen,
            by: r.carriedBy,
            at: r.carriedAt.toISOString(),
          }
        : null,
    evidence: evidence.get(r.id) ?? [],
  });
  return { open: open.map(view), cleared: cleared.map(view) };
}

/** Each issue's current rating, among `issueIds`. */
export async function currentRatings(issueIds: readonly string[]): Promise<RatedIssue[]> {
  if (issueIds.length === 0) return [];
  const rows = await db
    .selectDistinctOn([changeImpacts.issueId], {
      issueId: changeImpacts.issueId,
      type: changeImpacts.type,
      rating: changeImpacts.rating,
      reason: changeImpacts.reason,
      ratedAt: changeImpacts.createdAt,
    })
    .from(changeImpacts)
    .where(inArray(changeImpacts.issueId, [...issueIds]))
    .orderBy(changeImpacts.issueId, desc(changeImpacts.createdAt), desc(changeImpacts.id));
  return rows.map((r) => ({
    issueId: r.issueId,
    impact: { type: r.type, rating: r.rating, reason: r.reason },
    ratedAt: r.ratedAt,
  }));
}

/**
 * Keep a report, and clear the debts it names cleared. A report naming its fire supersedes every
 * current report that fire filed before it (ISS-912): those are kept, naming this one, and the fire's
 * reports are taken one at a time so two filed at once still leave exactly one current.
 */
export async function insertReport(
  tx: Tx,
  row: {
    projectId: string;
    report: CleanupReportRequest;
    reportedBy: string | null;
  },
): Promise<{ row: typeof cleanupReports.$inferSelect; supersedes: string[] }> {
  const { report } = row;
  if (report.fire) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${report.fire}, 912))`);
  }
  const [r] = await tx
    .insert(cleanupReports)
    .values({
      projectId: row.projectId,
      scheduleRunId: report.fire ?? null,
      branch: report.base.branch,
      headSha: report.base.sha.toLowerCase(),
      result: report.result,
      ci: report.ci ?? null,
      cleared: report.cleared,
      remains: report.remains,
      // a report covers nothing since the audit holds no change (ISS-1057); the column keeps history
      covers: [],
      reportedBy: row.reportedBy,
    })
    .returning();
  if (!r) throw new Error('cleanup_reports: insert returned no row');
  const superseded = report.fire
    ? await tx
        .update(cleanupReports)
        .set({ supersededBy: r.id })
        .where(
          and(
            eq(cleanupReports.scheduleRunId, report.fire),
            isNull(cleanupReports.supersededBy),
            ne(cleanupReports.id, r.id),
          ),
        )
        .returning({ id: cleanupReports.id })
    : [];
  const at = new Date();
  for (const c of report.cleared) {
    await tx
      .update(deliveryDebts)
      .set({ clearedReportId: r.id, clearedHow: c.how, clearedAt: at })
      .where(
        and(
          eq(deliveryDebts.id, c.debt),
          eq(deliveryDebts.projectId, row.projectId),
          isNull(deliveryDebts.clearedAt),
        ),
      );
  }
  return { row: r, supersedes: superseded.map((s) => s.id) };
}

/** The project's reports, newest first: the current ones, or with `superseded` every one. */
export async function readReports(
  projectId: string,
  opts: { superseded?: boolean } = {},
  limit = 50,
): Promise<CleanupReportView[]> {
  const rows = await db
    .select()
    .from(cleanupReports)
    .where(
      and(
        eq(cleanupReports.projectId, projectId),
        opts.superseded ? undefined : isNull(cleanupReports.supersededBy),
      ),
    )
    .orderBy(desc(cleanupReports.createdAt))
    .limit(limit);
  return rows.map(reportView);
}

export function reportView(r: typeof cleanupReports.$inferSelect): CleanupReportView {
  return {
    id: r.id,
    fireId: r.scheduleRunId,
    base: { branch: r.branch, sha: r.headSha },
    result: r.result,
    ci: r.ci,
    cleared: r.cleared as CleanupReportView['cleared'],
    remains: r.remains as CleanupReportView['remains'],
    reportedBy: r.reportedBy,
    reportedAt: r.createdAt.toISOString(),
    supersededBy: r.supersededBy,
  };
}

/** The project's newest current cleanup report on `branch`, or null where none stands on it. */
export async function lastReport(
  executor: Pick<Tx, 'select'>,
  projectId: string,
  branch: string,
): Promise<LastReport | null> {
  const [r] = await executor
    .select({
      id: cleanupReports.id,
      result: cleanupReports.result,
      branch: cleanupReports.branch,
      sha: cleanupReports.headSha,
      reportedAt: cleanupReports.createdAt,
    })
    .from(cleanupReports)
    .where(
      and(
        eq(cleanupReports.projectId, projectId),
        eq(cleanupReports.branch, branch),
        isNull(cleanupReports.supersededBy),
      ),
    )
    .orderBy(desc(cleanupReports.createdAt), desc(cleanupReports.id))
    .limit(1);
  return r ?? null;
}

/** When the newest change currently rated high, other than `exceptIssueId`, was marked landed. */
export async function lastHighLanding(
  projectId: string,
  exceptIssueId: string,
): Promise<Date | null> {
  const rows = (await db.execute(sql`
    SELECT max(i.merged_at) AS at
      FROM ${issues} i
      JOIN LATERAL (
        SELECT c.rating FROM ${changeImpacts} c
         WHERE c.issue_id = i.id
         ORDER BY c.created_at DESC, c.id DESC LIMIT 1
      ) r ON true
     WHERE i.project_id = ${projectId} AND i.id <> ${exceptIssueId}
       AND i.merged_at IS NOT NULL AND r.rating = 'high'`)) as unknown as {
    at: string | Date | null;
  }[];
  const at = rows[0]?.at;
  return at ? new Date(at) : null;
}
