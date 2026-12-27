// The database half of `tree-rules.ts:rootSubjectRefusal`: the open roots of a room's tree, read under
// a lock every thread of the room shares.

import { and, asc, inArray, isNull } from 'drizzle-orm';
import { conversationNodes } from '../db/schema-conversation-tree.js';
import { lockXact } from '../lib/advisory-lock.js';
import type { Executor } from './db-executor.js';
import { rootSubjectRefusal, SUBJECT_FIELDS } from './tree-rules.js';
import { type Channel, treeAbort } from './tree-shared.js';

type NodeRow = typeof conversationNodes.$inferSelect;

export async function assertRootSubject(
  tx: Executor,
  channel: Channel,
  node: NodeRow,
  before: NodeRow | null,
  path: string,
): Promise<void> {
  if (node.parentId !== null || (node.state !== 'open' && node.state !== 'waiting')) return;
  if (!SUBJECT_FIELDS.some((f) => f in node.fields)) return;
  const threads = [channel.id, ...channel.siblings];
  // the first thread's id is the room's lock: its holder waits on no other, so no cycle can form
  await lockXact(tx, 'conversationTree', [...threads].sort()[0] ?? channel.id);
  const roots = await tx
    .select()
    .from(conversationNodes)
    .where(
      and(
        inArray(conversationNodes.conversationId, threads),
        inArray(conversationNodes.state, ['open', 'waiting']),
        isNull(conversationNodes.parentId),
      ),
    )
    .orderBy(asc(conversationNodes.createdAt), asc(conversationNodes.id));
  const refusal = rootSubjectRefusal(node, before, roots, path);
  if (refusal) throw treeAbort([refusal]);
}
