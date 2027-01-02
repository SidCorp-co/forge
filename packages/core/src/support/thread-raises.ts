// The room agent's posts a technical raise landed in another thread's place (ISS-2283 c143).
import { and, desc, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { TECHNICAL } from './technical-channel.js';

/** Its raises into these threads of room `rid`, each under the thread it landed in. */
export async function raisesInto(
  rid: string,
  threads: readonly string[],
  window: { before?: Date | undefined; from?: Date | undefined },
  cap: number,
) {
  const landed = sql<string>`${supportActions.output} ->> 'thread'`;
  const rows = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      thread: landed,
      kind: supportActions.kind,
      tool: supportActions.tool,
      actorKind: supportActions.actorKind,
      label: supportActions.actorLabel,
      input: supportActions.input,
      output: supportActions.output,
      externalId: supportActions.externalId,
      conversationId: supportActions.conversationId,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        sql`${supportActions.kind} = 'routed'`,
        sql`${supportActions.tool} = ${TECHNICAL}`,
        sql`${supportActions.output} ->> 'rid' = ${rid}`,
        inArray(landed, [...threads]),
        window.before ? lt(supportActions.createdAt, window.before) : undefined,
        window.from ? gte(supportActions.createdAt, window.from) : undefined,
      ),
    )
    .orderBy(window.from ? supportActions.createdAt : desc(supportActions.createdAt))
    .limit(cap);
  return rows.map((r) => ({ ...r, rank: 0 }));
}
