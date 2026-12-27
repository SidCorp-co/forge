// The open item a signal key names in a project (REQ-47 BC-5): every door that joins a filing by its key reads it here.

import { and, desc, eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
import { linkedOf, phaseIn } from './list-read.js';
import { addOccurrenceIn } from './occurrences.js';
import type { FeedbackActor, Row } from './read.js';

/** The phases an item is closed at: a report of its signal key after them files a new item. */
const CLOSED: readonly string[] = ['verified', 'declined'];

/** The open item `signalKey` names in the project, a duplicate read as its root; null where none is. */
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

/** A filing naming `signalKey` joins its open item, else inserts one carrying it; either way one occurrence. */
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
