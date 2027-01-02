// The phase of a project's feedback items named by number, as the list reads them (`list-read.ts:phaseIn`),
// for a record that cites them in words: an owner ask's `what` naming FB-2 (ISS-2433).

import type { FeedbackPhase } from '@forge/contracts/feedback';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
import { linkedOf, phaseIn } from './list-read.js';

export async function feedbackPhasesBySeq(
  projectId: string,
  seqs: readonly number[],
): Promise<Map<number, FeedbackPhase>> {
  if (seqs.length === 0) return new Map();
  const rows = await db
    .select()
    .from(feedback)
    .where(and(eq(feedback.projectId, projectId), inArray(feedback.fbSeq, [...new Set(seqs)])));
  const linked = await linkedOf(projectId, rows);
  return new Map(rows.map((r) => [r.fbSeq, phaseIn(r, linked)]));
}
