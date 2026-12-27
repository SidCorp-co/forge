// A filing's signal key (REQ-47 BC-5): it joins the open item carrying the key as an occurrence, or files one.

import { and, desc, eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
import { linkedOf, phaseIn } from './list-read.js';
import { addOccurrenceIn } from './occurrences.js';
import type { FeedbackActor, Row } from './read.js';

const CLOSED: readonly string[] = ['verified', 'declined'];

export async function openItemOf(
  tx: Tx,
  projectId: string,
  signalKey: string,
): Promise<Row | null> {
  const named = await tx
    .select()
    .from(feedback)
    .where(and(eq(feedback.projectId, projectId), eq(feedback.signalKey, signalKey)))
    .orderBy(desc(feedback.createdAt));
  for (const row of named) {
    let item = row;
    if (row.duplicateOf) {
      const [root] = await tx.select().from(feedback).where(eq(feedback.id, row.duplicateOf));
      if (!root) continue;
      item = root;
    }
    if (item.redactedAt) continue;
    const phase = phaseIn(item, await linkedOf(projectId, [item]));
    if (!CLOSED.includes(phase)) return item;
  }
  return null;
}

export async function signalItemIn(
  tx: Tx,
  projectId: string,
  actor: FeedbackActor,
  signalKey: string,
  insert: (signalKey: string) => Promise<string>,
): Promise<{ id: string; created: boolean }> {
  const open = await openItemOf(tx, projectId, signalKey);
  const id = open?.id ?? (await insert(signalKey));
  await addOccurrenceIn(tx, id, actor, {
    projectId,
    issueId: null,
    runId: null,
    clientVersion: null,
  });
  return { id, created: !open };
}
