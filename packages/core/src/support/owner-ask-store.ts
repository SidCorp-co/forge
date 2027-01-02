// The record of what the owner asked an agent (ISS-1855, REQ-130 BC-4): written the moment an agent
// takes an ask in a room or a DM, with who carries it and when it falls due; updated as it moves; read
// by the owner's evening summary (`owner-ask-summary.ts`). Core keeps the row and refuses by name where
// the record cannot stand (a due time already past, an ask already settled); it asks nothing of the
// agent's words and moves no issue.

import { and, desc, eq, gte, inArray, ne, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { type OwnerAskStatus, supportOwnerAsks } from '../db/schema-support-owner-asks.js';
import { no, type Outcome } from './outcome.js';

export type OwnerAskRow = typeof supportOwnerAsks.$inferSelect;

/** How long a settled ask stays on the list the agent reads, so a day's finished work is still seen. */
const SETTLED_LISTED_MS = 7 * 86_400_000;

export interface NewOwnerAsk {
  projectId: string;
  askedBy: string;
  source: string | null;
  what: string;
  carriedBy: string;
  takenBy: string;
  dueAt: Date;
  waitsOn: string | null;
  issueId: string | null;
}

export async function fileOwnerAsk(
  ask: NewOwnerAsk,
  now: Date = new Date(),
): Promise<Outcome<OwnerAskRow>> {
  if (ask.dueAt.getTime() <= now.getTime()) {
    return no(
      'SUPPORT_OWNER_ASK_DUE_PAST',
      '/dueAt',
      `dueAt ${ask.dueAt.toISOString()} is not after now (${now.toISOString()}): give the time you will answer by, in the future`,
    );
  }
  const [row] = await db
    .insert(supportOwnerAsks)
    .values({ ...ask, lastUpdateAt: now, createdAt: now })
    .returning();
  if (!row) throw new Error('support: an owner ask was not written');
  return { ok: true, value: row };
}

export interface OwnerAskUpdate {
  correction?: { what: string; why: string; by: string | null } | undefined;
  status?: OwnerAskStatus | undefined;
  note?: string | undefined;
  waitsOn?: string | null | undefined;
  dueAt?: Date | undefined;
  issueId?: string | null | undefined;
}

/** Says something on an ask: any update restarts its past-due clock; a settled ask takes no more. */
export async function updateOwnerAsk(
  projectId: string,
  id: string,
  update: OwnerAskUpdate,
  now: Date = new Date(),
): Promise<Outcome<OwnerAskRow>> {
  const [row] = await db
    .select()
    .from(supportOwnerAsks)
    .where(and(eq(supportOwnerAsks.projectId, projectId), eq(supportOwnerAsks.id, id)))
    .limit(1);
  if (!row) {
    return no(
      'SUPPORT_OWNER_ASK_UNKNOWN',
      '/ask',
      `${id} is no owner ask of this project; list them with GET /api/projects/${projectId}/support/owner-asks`,
    );
  }
  if (row.status !== 'open') {
    return no(
      'SUPPORT_OWNER_ASK_SETTLED',
      '/ask',
      `ask ${id} was settled as ${row.status}; a new ask is a new record (POST /api/projects/${projectId}/support/owner-asks)`,
    );
  }
  if (update.dueAt && update.dueAt.getTime() <= now.getTime()) {
    return no(
      'SUPPORT_OWNER_ASK_DUE_PAST',
      '/dueAt',
      `dueAt ${update.dueAt.toISOString()} is not after now (${now.toISOString()}): move the due to a time you will answer by`,
    );
  }
  const settling = update.status !== undefined && update.status !== 'open';
  const fix = update.correction;
  const [saved] = await db
    .update(supportOwnerAsks)
    .set({
      ...(fix
        ? {
            what: fix.what,
            whatCorrections: [
              ...row.whatCorrections,
              { before: row.what, by: fix.by, why: fix.why, at: now.toISOString() },
            ],
          }
        : {}),
      ...(update.status !== undefined ? { status: update.status } : {}),
      ...(update.note !== undefined ? { note: update.note } : {}),
      ...(update.waitsOn !== undefined ? { waitsOn: update.waitsOn } : {}),
      ...(update.dueAt !== undefined ? { dueAt: update.dueAt } : {}),
      ...(update.issueId !== undefined ? { issueId: update.issueId } : {}),
      lastUpdateAt: now,
      settledAt: settling ? now : null,
    })
    .where(eq(supportOwnerAsks.id, id))
    .returning();
  if (!saved) throw new Error('support: an owner ask vanished under its update');
  return { ok: true, value: saved };
}

/** The project's open asks and those settled this week, newest first. */
export async function ownerAsksOf(
  projectId: string,
  now: Date = new Date(),
): Promise<OwnerAskRow[]> {
  return db
    .select()
    .from(supportOwnerAsks)
    .where(
      and(
        eq(supportOwnerAsks.projectId, projectId),
        or(
          eq(supportOwnerAsks.status, 'open'),
          gte(supportOwnerAsks.settledAt, new Date(now.getTime() - SETTLED_LISTED_MS)),
        ),
      ),
    )
    .orderBy(desc(supportOwnerAsks.createdAt));
}

/** An open ask past its due with no word since: the owner's summary names it as slipped. */
export const slippedAsk = (a: Pick<OwnerAskRow, 'status' | 'dueAt' | 'lastUpdateAt'>, now: Date) =>
  a.status === 'open' &&
  a.dueAt.getTime() < now.getTime() &&
  a.lastUpdateAt.getTime() <= a.dueAt.getTime();

const ASK_TAIL = /\s\[ask ([0-9a-f-]{36}), from .*\]$/;

export const askTailOf = (a: Pick<OwnerAskRow, 'id' | 'projectId' | 'source'>): string =>
  ` [ask ${a.id}, from ${a.source ?? 'no source recorded'}; once done, settle it: PATCH /api/projects/${a.projectId}/support/owner-asks/${a.id} {"status":"done","note":"<where it was told>"}]`;

export const askIdOfLine = (line: string): string | null => line.match(ASK_TAIL)?.[1] ?? null;

export const withoutAskTail = (line: string): string => line.replace(ASK_TAIL, '');

export async function withoutSettledAsks(lines: readonly string[]): Promise<string[]> {
  const asks = [...new Set(lines.flatMap((l) => askIdOfLine(l) ?? []))];
  if (asks.length === 0) return [...lines];
  const settled = await db
    .select({ id: supportOwnerAsks.id })
    .from(supportOwnerAsks)
    .where(and(inArray(supportOwnerAsks.id, asks), ne(supportOwnerAsks.status, 'open')));
  const gone = new Set(settled.map((r) => r.id));
  return lines.filter((l) => !gone.has(askIdOfLine(l) ?? ''));
}
