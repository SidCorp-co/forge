// What a room agent's post passed on from a master (ISS-2092, FB-1179): the case answer or the hand-over
// recorded in the thread after the agent's previous post, and the project whose master said it.

import { and, desc, eq, gt, inArray, lte } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages } from '../db/schema-cases.js';
import { supportActions } from '../db/schema-support.js';
import { CASE_ANSWER_TOOL } from './case-answer.js';
import { TELL_TOOL } from './master-tell.js';

export interface RelayedWords {
  projectId: string;
  /** The case it was said in, or null for a hand-over outside a case. */
  caseId: string | null;
  text: string;
}

export async function relayedInto(
  conversationId: string,
  after: Date | null,
  upTo: Date,
): Promise<RelayedWords | null> {
  const [row] = await db
    .select({
      projectId: supportActions.projectId,
      tool: supportActions.tool,
      input: supportActions.input,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.conversationId, conversationId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        inArray(supportActions.tool, [CASE_ANSWER_TOOL, TELL_TOOL]),
        lte(supportActions.createdAt, upTo),
        ...(after ? [gt(supportActions.createdAt, after)] : []),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  if (!row) return null;
  const input = row.input as { note?: string; case?: string; for?: string };
  if (row.tool === TELL_TOOL) {
    return { projectId: input.for ?? row.projectId, caseId: null, text: input.note ?? '' };
  }
  if (!input.case) return null;
  const [said] = await db
    .select({ projectId: caseMessages.authorProjectId, body: caseMessages.body })
    .from(caseMessages)
    .where(and(eq(caseMessages.caseId, input.case), inArray(caseMessages.authorRole, ['master', 'peer_master'])))
    .orderBy(desc(caseMessages.seq))
    .limit(1);
  return said ? { projectId: said.projectId, caseId: input.case, text: said.body } : null;
}
