// The cases waiting on the owner or on the admin agent (ISS-1536 phase 4, ISS-2394): what their Needs-you list reads to put a case in it
// beside every other decision (`development/needs-you-cases.ts`). A case waits on him only through a
// wait that carried options and a recommendation (`rules.ts:CASE_ESCALATION_NEEDS_OPTIONS`), so the
// latest wait message is the question he decides from. It writes nothing.

import { type CaseOption, overtakenEntry } from '@forge/contracts/cases';
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerProject } from '../db/read-memo.js';
import { caseMessages, cases } from '../db/schema-cases.js';

export interface CaseWaitingOnOwner {
  id: string;
  title: string;
  /** What the escalating seat wrote: the question in its own words. */
  body: string;
  options: CaseOption[];
  recommendation: string | null;
  since: Date;
  overtaken: { body: string; evidence: string } | null;
}

export type NeedsYouSeat = 'owner' | 'admin_agent';

export type CaseInNeedsYou = CaseWaitingOnOwner & { seat: NeedsYouSeat };

/**
 * A project's cases that wait on its owner or admin_agent seat, with the wait that put each there; oldest first. Read
 * per project through the request's memo, so a person's twelve projects send two statements, not
 * twenty-four (`db/read-memo.ts:memoizedPerProject`: a read of every project at once is asked in the request's first wave, not held for the reads that may ask it later, ISS-1579).
 */
export async function casesWaitingInNeedsYou(projectId: string): Promise<CaseInNeedsYou[]> {
  const held = await memoizedPerProject('casesWaitingInNeedsYou', [projectId], waitingRead);
  return held.get(projectId) ?? [];
}

export const casesWaitingOnOwner = async (projectId: string): Promise<CaseWaitingOnOwner[]> =>
  (await casesWaitingInNeedsYou(projectId)).filter((c) => c.seat === 'owner');

async function waitingRead(projectIds: readonly string[]): Promise<Map<string, CaseInNeedsYou[]>> {
  const out = new Map<string, CaseInNeedsYou[]>(projectIds.map((id) => [id, []]));
  const rows = await db
    .select()
    .from(cases)
    .where(
      and(
        inArray(cases.projectId, [...projectIds]),
        eq(cases.state, 'waiting'),
        inArray(cases.waitingOnRole, ['owner', 'admin_agent']),
      ),
    )
    .orderBy(asc(cases.updatedAt), asc(cases.id));
  if (rows.length === 0) return out;
  const waits = await db
    .select()
    .from(caseMessages)
    .where(
      and(
        inArray(
          caseMessages.caseId,
          rows.map((r) => r.id),
        ),
        or(inArray(caseMessages.move, ['wait', 'overtaken']), eq(caseMessages.authorRole, 'owner')),
      ),
    )
    .orderBy(desc(caseMessages.seq));
  for (const r of rows) {
    const log = waits.filter((w) => w.caseId === r.id);
    const wait = log.find((w) => w.move === 'wait');
    const record = overtakenEntry(log, (m) => m.authorRole);
    // a wait on him without options cannot be written (`CASE_ESCALATION_NEEDS_OPTIONS`): one found is
    // a broken record, named, never listed as a guess or left out
    if (!wait?.options) {
      throw new Error(
        `cases: case ${r.id} waits on the ${r.waitingOnRole} but its latest wait carries no options; the record breaks CASE_ESCALATION_NEEDS_OPTIONS`,
      );
    }
    out.get(r.projectId)?.push({
      id: r.id,
      seat: r.waitingOnRole as NeedsYouSeat,
      title: r.title,
      body: wait.body,
      options: wait.options,
      recommendation: wait.recommendation,
      since: wait.createdAt,
      overtaken: record ? { body: record.body, evidence: record.evidence ?? '' } : null,
    });
  }
  return out;
}
