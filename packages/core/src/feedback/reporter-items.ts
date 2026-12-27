/**
 * A reporter's own items on a project, read and settled without membership of it: the client seat's
 * door (REQ-123). The caller has decided who the person is; only their own reports are answered.
 */

import type { FeedbackSummary } from '@forge/contracts/feedback';
import type { ActorAgency } from '@forge/contracts/permissions';
import { and, eq, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback, feedbackOccurrences } from '../db/schema-feedback.js';
import { listFeedbackIn } from './list-page-read.js';
import { rowIn } from './read.js';
import type { Refusal } from '../lib/refusal.js';
import { inTx, lockFeedback, personalActIn } from './service.js';

const ownOf = (projectId: string, userId: string) =>
  and(
    eq(feedback.projectId, projectId),
    or(
      eq(feedback.reportedBy, userId),
      sql`EXISTS (SELECT 1 FROM ${feedbackOccurrences} WHERE ${feedbackOccurrences.feedbackId} = ${feedback.id} AND ${feedbackOccurrences.reportedBy} = ${userId})`,
    ),
  );

export interface OwnItem {
  summary: FeedbackSummary;
  answer: string | null;
  /** Whether the person filed it, so they alone confirm it works or does not. */
  filed: boolean;
}

export async function reporterItems(
  projectId: string,
  viewer: { userId: string; agency: ActorAgency },
): Promise<OwnItem[]> {
  const rows = await db
    .select({ id: feedback.id, answer: feedback.answer, reportedBy: feedback.reportedBy })
    .from(feedback)
    .where(ownOf(projectId, viewer.userId));
  if (rows.length === 0) return [];
  const listed = await listFeedbackIn(viewer, projectId, { ids: rows.map((r) => r.id) });
  if (!listed.ok) {
    throw new Error(`feedback: a reporter's own items were refused: ${listed.refusals[0]?.detail}`);
  }
  const by = new Map(rows.map((r) => [r.id, r]));
  return listed.list.feedback.map((summary) => ({
    summary,
    answer: by.get(summary.id)?.answer ?? null,
    filed: by.get(summary.id)?.reportedBy === viewer.userId,
  }));
}

/** The reporter's own word on an item they filed: it works, or it does not yet. */
export async function reporterSettles(input: {
  projectId: string;
  id: string;
  actor: { userId: string; agency: ActorAgency };
  act: 'verified' | 'reopened';
  note?: string | undefined;
}): Promise<{ found: boolean; refused: Refusal[] }> {
  let found = true;
  const refused = await inTx(async (tx) => {
    await lockFeedback(tx, input.projectId);
    const [own] = await tx
      .select({ fbSeq: feedback.fbSeq })
      .from(feedback)
      .where(
        and(
          eq(feedback.id, input.id),
          eq(feedback.projectId, input.projectId),
          eq(feedback.reportedBy, input.actor.userId),
        ),
      )
      .limit(1);
    if (!own) {
      found = false;
      return null;
    }
    const row = await rowIn(tx, input.projectId, `FB-${own.fbSeq}`, true);
    const one = await personalActIn(tx, row, input.actor, input.act, input.note);
    return one ? [one] : null;
  });
  return { found, refused: refused ?? [] };
}
