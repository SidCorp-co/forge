import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';

export const UNANSWERED_ALARM_TOOL = 'unanswered_alarm';

export async function alarmedOf(roomId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const raised = await db
    .select({ id: supportActions.externalId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.tool, UNANSWERED_ALARM_TOOL),
        inArray(supportActions.externalId, [...ids]),
      ),
    );
  return new Set(raised.map((r) => String(r.id)));
}
