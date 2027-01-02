// The reasoned decisions written on issues (ISS-607): a `decision` record carrying a `why`, the
// shape a master or a person writes to say why an item waits. A decision core writes for a route or a
// suggestion carries no `why`, so it is never read as somebody's answer here, and a withdrawn one
// is nobody's answer any more (ISS-585).

import {
  ANSWERS_FIELD,
  ASK_RECORD_FIELDS,
  RECORD_BY_FIELD,
  recordAction,
} from '@forge/contracts/record-events';
import { and, desc, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { activityLog } from '../../db/schema-activity.js';
import { readDecisionUntil } from './decision-until.js';
import { notWithdrawnSql } from './withdrawn.js';

export interface ReasonedDecision {
  /** The decision's record id: what the settle door takes (ISS-1538). */
  id: string;
  issueId: string;
  at: Date;
  actorType: string;
  actorId: string;
  decision: string | null;
  why: string;
  /**
   * The `until` field where it names a date (an ISO 8601 date, or a date-time with its zone): the
   * decision stops holding once it has passed. Null for no `until` or a condition, which holds.
   */
  until: Date | null;
  /**
   * The `until` field where it names a condition rather than a date: the decision holds while the item
   * waits on the act it was recorded on, however long (ISS-1037). Null for no `until` or a date.
   */
  condition: string | null;
  askedOutside?: { by: string; where: string; at: string };
  recordBy?: string;
  answers?: string;
}

interface Field {
  key?: unknown;
  value?: unknown;
}

const fieldOf = (fields: unknown, key: string): string | null => {
  if (!Array.isArray(fields)) return null;
  const hit = (fields as Field[]).find((f) => f?.key === key && typeof f.value === 'string');
  const value = typeof hit?.value === 'string' ? hit.value.trim() : '';
  return value.length > 0 ? value : null;
};

/** The date an `until` names, or null for none or a condition, which only a date it names ends (`decision-until.ts`). */
const dateOf = (text: string | null): Date | null => {
  if (!text) return null;
  const until = readDecisionUntil(text);
  return until.kind === 'date' ? until.at : null;
};

/** The condition an `until` names, or null for none or a date (`decision-until.ts`). */
const conditionOf = (text: string | null): string | null => {
  if (!text) return null;
  const until = readDecisionUntil(text);
  return until.kind === 'condition' ? until.text : null;
};

/**
 * Every reasoned decision on these issues that still stands, newest first, but those whose writer is
 * one of `exceptUserIds` (the steward's own account): the steward never reads its own record as an
 * answer, and nobody's withdrawn one.
 */
export async function reasonedDecisionsOn(
  issueIds: readonly string[],
  exceptUserIds: readonly string[] = [],
): Promise<ReasonedDecision[]> {
  if (issueIds.length === 0) return [];
  const rows = await db
    .select({
      id: activityLog.id,
      issueId: activityLog.issueId,
      at: activityLog.createdAt,
      actorType: activityLog.actorType,
      actorId: activityLog.actorId,
      payload: activityLog.payload,
    })
    .from(activityLog)
    .where(
      and(
        inArray(activityLog.issueId, [...issueIds]),
        sql`${activityLog.action} = ${recordAction('decision')}`,
        notWithdrawnSql,
      ),
    )
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id));
  const except = new Set(exceptUserIds);
  return rows.flatMap((row) => {
    if (row.actorType === 'user' && except.has(row.actorId)) return [];
    const d = reasonedOf(row);
    return d ? [d] : [];
  });
}

/** One `decision` record read as a reasoned decision, or null where it carries no `why`. */
export function reasonedOf(row: {
  id: string;
  issueId: string;
  at: Date;
  actorType: string;
  actorId: string;
  payload: unknown;
}): ReasonedDecision | null {
  const fields = (row.payload as { fields?: unknown } | null)?.fields;
  const why = fieldOf(fields, 'why');
  if (!why) return null;
  return {
    id: row.id,
    issueId: row.issueId,
    at: row.at,
    actorType: row.actorType,
    actorId: row.actorId,
    decision: fieldOf(fields, 'decision'),
    why,
    until: dateOf(fieldOf(fields, 'until')),
    condition: conditionOf(fieldOf(fields, 'until')),
    ...askedOutsideOf(fields),
    ...recordByOf(fields),
    ...answersOf(fields),
  };
}

function answersOf(fields: unknown): Pick<ReasonedDecision, 'answers'> {
  const answers = fieldOf(fields, ANSWERS_FIELD)?.toLowerCase();
  return answers ? { answers } : {};
}

function recordByOf(fields: unknown): Pick<ReasonedDecision, 'recordBy'> {
  const recordBy = fieldOf(fields, RECORD_BY_FIELD);
  return recordBy ? { recordBy } : {};
}

function askedOutsideOf(fields: unknown): Pick<ReasonedDecision, 'askedOutside'> {
  const [by, where, at] = ASK_RECORD_FIELDS.map((k) => fieldOf(fields, k));
  return by && where && at ? { askedOutside: { by, where, at } } : {};
}
