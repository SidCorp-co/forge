// The reads of the case record (ISS-1536): one case with its seats and ordered log, and a project's
// list. Each answers the contract's views; none writes.

import {
  CASE_NO_ORIGIN,
  type CaseMessageView,
  type CaseRole,
  type CaseState,
  type CaseSummary,
  type CaseView,
} from '@forge/contracts/cases';
import { and, asc, desc, eq, exists, gt, inArray, isNotNull, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  type CaseMessageRow,
  type CaseParticipantRow,
  type CaseRow,
  caseMessages,
  caseParticipants,
  cases,
} from '../db/schema-cases.js';
import type { Seat } from './rules.js';

export const caseRowOf = async (id: string): Promise<CaseRow | null> =>
  (await db.select().from(cases).where(eq(cases.id, id)).limit(1))[0] ?? null;

export async function seatsOf(caseId: string): Promise<CaseParticipantRow[]> {
  return db
    .select()
    .from(caseParticipants)
    .where(eq(caseParticipants.caseId, caseId))
    .orderBy(asc(caseParticipants.joinedAt), asc(caseParticipants.id));
}

export const seatOfRow = (p: Pick<CaseParticipantRow, 'role' | 'projectId'>): Seat => ({
  role: p.role,
  projectId: p.projectId,
});

/** The projects whose grants reach a case: its own and every seat's. */
export const projectsOfCase = (
  row: Pick<CaseRow, 'projectId'>,
  seats: readonly Seat[],
): string[] => [row.projectId, ...seats.map((s) => s.projectId)];

/** Every project whose grants reach this case (its own and its seats'), or null where there is no such case (ISS-1786). */
export async function projectsOfCaseId(caseId: string): Promise<string[] | null> {
  const row = await caseRowOf(caseId);
  if (!row) return null;
  return projectsOfCase(row, (await seatsOf(caseId)).map(seatOfRow));
}

function summaryOf(row: CaseRow): CaseSummary {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    state: row.state,
    waitingOn:
      row.waitingOnRole && row.waitingOnProjectId
        ? { role: row.waitingOnRole, projectId: row.waitingOnProjectId }
        : null,
    followUpAt: row.followUpAt?.toISOString() ?? null,
    outcome: row.outcome,
    openedBy: row.openedByRole,
    order: row.orderId,
    messages: row.lastSeq,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const messageViewOf = (m: CaseMessageRow): CaseMessageView => ({
  seq: m.seq,
  by: { role: m.authorRole, projectId: m.authorProjectId, userId: m.authorUserId },
  move: m.move,
  body: m.body,
  options: m.options,
  recommendation: m.recommendation,
  evidence: m.evidence,
  ...(m.reason === null ? {} : { reason: m.reason }),
  at: m.createdAt.toISOString(),
});

function originOf(row: CaseRow): CaseView['origin'] {
  const { originRid: rid, originThread: thread, originMessageId: message } = row;
  return rid && thread && message ? { rid, thread, message } : { none: CASE_NO_ORIGIN };
}

/** One case as every face reads it; `after` keeps only the log past that sequence number. */
export async function caseView(row: CaseRow, after = 0): Promise<CaseView> {
  const [seats, log] = await Promise.all([
    seatsOf(row.id),
    db
      .select()
      .from(caseMessages)
      .where(and(eq(caseMessages.caseId, row.id), gt(caseMessages.seq, after)))
      .orderBy(asc(caseMessages.seq)),
  ]);
  return {
    ...summaryOf(row),
    origin: originOf(row),
    participants: seats.map((p) => ({
      role: p.role,
      projectId: p.projectId,
      joinedAt: p.joinedAt.toISOString(),
    })),
    log: log.map(messageViewOf),
  };
}

/**
 * A project's cases, the latest moved first, optionally by state and by the seat they wait on.
 * `seated` adds the cases of another project this project holds a peer_master seat on (ISS-1776), the
 * ones its master may read (`access.ts:caseReader`) but never found, because it lists its own project.
 */
export async function listCases(
  projectId: string,
  filter: { states?: readonly CaseState[]; waitingOn?: CaseRole; seated?: boolean } = {},
): Promise<CaseSummary[]> {
  const own = eq(cases.projectId, projectId);
  const seatedOn = exists(
    db
      .select({ id: caseParticipants.id })
      .from(caseParticipants)
      .where(
        and(
          eq(caseParticipants.caseId, cases.id),
          eq(caseParticipants.projectId, projectId),
          eq(caseParticipants.role, 'peer_master'),
        ),
      ),
  );
  const rows = await db
    .select()
    .from(cases)
    .where(
      and(
        filter.seated ? or(own, seatedOn) : own,
        filter.states?.length ? inArray(cases.state, [...filter.states]) : undefined,
        filter.waitingOn ? eq(cases.waitingOnRole, filter.waitingOn) : undefined,
      ),
    )
    .orderBy(desc(cases.updatedAt), desc(cases.id));
  return rows.map(summaryOf);
}

export async function askingCaseOf(
  projectId: string,
  caseId: string,
): Promise<{ id: string; by: string | null } | null> {
  const row = await caseRowOf(caseId);
  if (!row || row.projectId !== projectId) return null;
  const [first] = await db
    .select({ by: caseMessages.authorUserId })
    .from(caseMessages)
    .where(
      and(
        eq(caseMessages.caseId, caseId),
        inArray(caseMessages.authorRole, ['asker', 'owner']),
        isNotNull(caseMessages.authorUserId),
      ),
    )
    .orderBy(asc(caseMessages.seq))
    .limit(1);
  return { id: row.id, by: first?.by ?? null };
}
