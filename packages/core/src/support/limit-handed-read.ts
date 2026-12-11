import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';

/** The tool a usage-limit hand-over to a room's bot is recorded under (ISS-1766). */
export const LIMIT_HANDED_TOOL = 'usage_limit_handed';

/** Of `ids`, the messages whose usage-limit fact was already handed to the room's bot. */
export async function limitHandedOf(roomId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ output: supportActions.output })
    .from(supportActions)
    .where(and(eq(supportActions.roomId, roomId), eq(supportActions.tool, LIMIT_HANDED_TOOL)));
  const handed = new Set(
    rows.flatMap((r) => ((r.output as { messages?: string[] } | null)?.messages ?? []) as string[]),
  );
  return new Set(ids.filter((id) => handed.has(id)));
}
