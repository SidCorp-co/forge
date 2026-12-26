import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, cases } from '../db/schema-cases.js';
import { supportActions } from '../db/schema-support.js';
import { no, type Outcome } from './outcome.js';
import { insertAction, type RoomRow } from './store.js';

const CITED = 'owner_word_cited';

export interface OwnerWord {
  id: string;
  at: Date;
  thread: string;
}

/** ISS-1856: one owner message answers a case once, and only a wait begun before he wrote it. */
export async function ownerWordRefusal(caseId: string, word: OwnerWord): Promise<Outcome<null>> {
  const [earlier] = await db
    .select({ at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, CITED),
        sql`${supportActions.input} ->> 'caseId' = ${caseId}`,
        sql`${supportActions.input} ->> 'message' = ${word.id}`,
      ),
    )
    .limit(1);
  if (earlier) {
    return no(
      'SUPPORT_OWNER_WORD_ALREADY_CITED',
      '/message',
      `his message ${word.id} is in case ${caseId} already, taken at ${earlier.at.toISOString()}: one message of his answers a case once. Cite a message he wrote for the wait the case holds now, or ask him again. Nothing was recorded.`,
    );
  }
  const [row] = await db
    .select({ state: cases.state, role: cases.waitingOnRole })
    .from(cases)
    .where(eq(cases.id, caseId))
    .limit(1);
  if (row?.state !== 'waiting' || row.role !== 'owner') return { ok: true, value: null };
  const [wait] = await db
    .select({ at: caseMessages.createdAt })
    .from(caseMessages)
    .where(and(eq(caseMessages.caseId, caseId), eq(caseMessages.move, 'wait')))
    .orderBy(desc(caseMessages.seq))
    .limit(1);
  if (wait && word.at < wait.at) {
    return no(
      'SUPPORT_OWNER_WORD_BEFORE_WAIT',
      '/message',
      `his message ${word.id} was written at ${word.at.toISOString()}, before case ${caseId} began waiting on him at ${wait.at.toISOString()}: it answers an earlier wait, not this one. Cite a message he wrote since, or ask him again. Nothing was recorded and the case still waits on him.`,
    );
  }
  return { ok: true, value: null };
}

export async function recordOwnerWord(room: RoomRow, caseId: string, word: OwnerWord) {
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: word.thread,
    kind: 'routed',
    actorKind: 'core',
    tool: CITED,
    input: { caseId, message: word.id },
  });
}
