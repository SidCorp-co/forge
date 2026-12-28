import { and, eq, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { derivedScope } from './scope.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A person's message in a room of this project, named by its id or by the chat's own message id, and
 * who wrote it where their chat account is linked (ISS-2321 c11); null where the project holds none.
 */
export async function askingMessageOf(
  projectId: string,
  ref: string,
): Promise<{ id: string; by: string | null } | null> {
  const rows = await db
    .select({
      id: conversationMessages.id,
      conversationId: conversationMessages.conversationId,
      by: conversationMessages.authorUserId,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.role, 'user'),
        UUID.test(ref)
          ? or(eq(conversationMessages.id, ref), eq(conversationMessages.externalId, ref))
          : eq(conversationMessages.externalId, ref),
      ),
    )
    .limit(5);
  for (const row of rows) {
    if ((await derivedScope(row.conversationId)).includes(projectId)) {
      return { id: row.id, by: row.by };
    }
  }
  return null;
}
