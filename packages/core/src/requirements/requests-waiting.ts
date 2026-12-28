// The chat or direct requests waiting on agreement (REQ-76 BC-9): a draft requirement whose revision
// is proposed — what a person or the assistant recorded from a chat. Under a profile that turns
// `master_admitted_only` off these are master work (`masters/owed.ts`), and the agree gate that
// profile also turns off lets the master agree and break each down itself.

import type { IntakeDraftCode } from '@forge/contracts/intake-drafts';
import { requirementKey } from '@forge/contracts/requirements';
import { and, asc, eq, exists, inArray, notExists } from 'drizzle-orm';
import { db } from '../db/client.js';
import { intakeDrafts } from '../db/schema-intake.js';
import { requirementRevisions, requirements } from '../db/schema-requirements.js';
import { statusFactsOf } from './standing-facts.js';
import { heldByDecision } from './standing-held.js';

export async function proposedDraftRequirements(projectId: string): Promise<{ key: string }[]> {
  const rows = await db
    .select({ reqSeq: requirements.reqSeq })
    .from(requirements)
    .where(
      and(
        eq(requirements.projectId, projectId),
        eq(requirements.status, 'draft'),
        exists(
          db
            .select({ revision: requirementRevisions.revision })
            .from(requirementRevisions)
            .where(
              and(
                eq(requirementRevisions.requirementId, requirements.id),
                eq(requirementRevisions.state, 'proposed'),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(requirements.reqSeq));
  return rows.map((r) => ({ key: requirementKey(r.reqSeq) }));
}

/**
 * Draft requirements the intake assistant could not draft and will not try again (ISS-772,
 * requirement-lifecycle r20 start → draft: "where it cannot run, core owes the requirement to the
 * master on every sweep"): its draft ended failed with no retry owed, a withheld one from its first
 * failure, and nobody has written it since. Each names the failure's code. A later draft that
 * succeeds, a revision proposed or current, a move out of draft, or its newest decision holding it by
 * a date to come or a condition takes it off (ISS-2283 c112: sidpeak REQ-17 stayed named with
 * revision 1 current).
 */
export async function intakeFailedRequirements(
  projectId: string,
  now: Date = new Date(),
): Promise<{ key: string; code: IntakeDraftCode }[]> {
  const rows = await db
    .select({ id: requirements.id, reqSeq: requirements.reqSeq, code: intakeDrafts.code })
    .from(requirements)
    .innerJoin(intakeDrafts, eq(intakeDrafts.requirementId, requirements.id))
    .where(
      and(
        eq(requirements.projectId, projectId),
        eq(requirements.status, 'draft'),
        eq(intakeDrafts.outcome, 'failed'),
        eq(intakeDrafts.retryOwed, false),
        notExists(
          db
            .select({ revision: requirementRevisions.revision })
            .from(requirementRevisions)
            .where(
              and(
                eq(requirementRevisions.requirementId, requirements.id),
                inArray(requirementRevisions.state, ['proposed', 'current']),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(requirements.reqSeq));
  const facts = rows.length > 0 ? await statusFactsOf(rows.map((r) => r.id)) : null;
  const unheld = rows.filter((r) => {
    const since = facts?.since.get(r.id);
    return !since || !heldByDecision(facts?.held.get(r.id) ?? null, since, now);
  });
  return unheld.map((r) => {
    // intake_drafts_shape_chk holds a code on every failed draft
    if (!r.code) throw new Error(`intake: REQ-${r.reqSeq}'s failed draft holds no code`);
    return { key: requirementKey(r.reqSeq), code: r.code };
  });
}
