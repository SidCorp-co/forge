// An ask puts to a person what they have not decided (ISS-2111, planted case 3): one that an effective
// decision already settles, by its subject or by the point it stands on, is refused naming that decision.

import type { ReserveAskRequest } from '@forge/contracts/conversation-tree';
import { and, eq, or } from 'drizzle-orm';
import { conversationDecisions } from '../db/schema-conversation-tree.js';
import type { Executor } from './db-executor.js';
import { keyOf } from './tree-rules.js';
import { refuse, ruledAt, type TreeOutcome } from './tree-shared.js';

export async function askDecided(
  tx: Executor,
  conversationId: string,
  projectId: string,
  req: ReserveAskRequest,
): Promise<TreeOutcome<never> | null> {
  const subjectKey = keyOf(req.subject);
  const node = req.node ?? null;
  const [decided] = await tx
    .select()
    .from(conversationDecisions)
    .where(
      and(
        eq(conversationDecisions.projectId, projectId),
        eq(conversationDecisions.state, 'effective'),
        node
          ? or(
              eq(conversationDecisions.subjectKey, subjectKey),
              eq(conversationDecisions.nodeId, node),
            )
          : eq(conversationDecisions.subjectKey, subjectKey),
      ),
    )
    .limit(1);
  if (!decided) return null;
  return refuse(
    'TREE_ASK_DECIDED',
    node && decided.nodeId === node ? '/node' : '/subject',
    `decision ${decided.id} already settles this: ${decided.decidedByLabel ?? decided.decidedByKey} decided "${decided.statement}" (${decided.subject}) on ${ruledAt(decided).toISOString()}; act on it and ask nothing again. Only a person who disagrees replaces it, with POST /api/conversations/${conversationId}/tree/decisions on the same subject`,
  );
}
