// An escalated case put to the owner once in the project's technical channel (ISS-1536 phase 4,
// REQ-110; owner 2026-12-03: when a case needs his decision Babo may ask him there, once, with options
// and a recommendation, and his reply there or in Forge lands in the case). It rides the one owner-ask
// route (`owner-ask.ts:askOwner { case }`), never a second post path: the ask is recorded on the asking
// thread with the case it names and the wait it was made for, and his reply is written into the case
// as his say (`answerCase`). The case itself is never mirrored: only the agent's own question goes.

import type { CaseView } from '@forge/contracts/cases';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { resolveSpeaker } from '../assistant/index.js';
import { type CaseActor, readCase, sayInCase } from '../cases/index.js';
import { db } from '../db/client.js';
import { cases } from '../db/schema-cases.js';
import { supportActions } from '../db/schema-support.js';
import { outsideTokenScope } from '../credentials/pat-scope.js';
import { logger } from '../lib/logger.js';
import { ownerRoleGap, ownerSetupStep } from './kept-answers.js';
import { no, type Outcome } from './outcome.js';
import { type ActionRow, insertAction, type RoomRow } from './store.js';
import { roomAuth } from './thread.js';

const ASK = 'ask_owner';
const ANSWER = 'owner_answer';

/** What an ask records of the case it puts to him: the case, and the wait (its message number) it was made for. */
export interface CaseAsked {
  caseId: string;
  caseSeq: number;
}

const roomActor = (room: RoomRow): CaseActor => ({
  userId: room.principalUserId,
  agency: 'agent',
  roomAgentFor: room.projectId,
});

/**
 * Whether the case is one the owner may be asked: readable by this room, in its project, and waiting on
 * the owner seat; and whether it was already put to him for this wait. Refused by name, nothing posted.
 */
export async function caseToAsk(room: RoomRow, caseId: string): Promise<Outcome<CaseAsked>> {
  const read = await readCase(roomActor(room), caseId);
  if (!read.ok) {
    return no(
      'SUPPORT_OWNER_QUESTION_UNKNOWN',
      '/case',
      `${caseId} names no case this room reads, so the owner's answer would land nowhere; nothing was asked`,
    );
  }
  const c: CaseView = read.value;
  if (c.projectId !== room.projectId) {
    return no(
      'SUPPORT_OWNER_QUESTION_UNKNOWN',
      '/case',
      `case ${caseId} is another project's than this room's: its own room asks for it; nothing was asked`,
    );
  }
  const wait = [...c.log].reverse().find((m) => m.move === 'wait');
  if (c.state !== 'waiting' || c.waitingOn?.role !== 'owner' || !wait) {
    return no(
      'SUPPORT_OWNER_QUESTION_UNKNOWN',
      '/case',
      `case ${caseId} does not wait on the owner (it is ${c.state}${c.waitingOn ? ` on the ${c.waitingOn.role}` : ''}): he is asked only for a case that waits on him, so put it to his seat first with support.case_say { case, body, waitOn: { role: owner }, options, recommendation }; nothing was asked`,
    );
  }
  const [first] = await db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, ASK),
        sql`${supportActions.input} ->> 'caseId' = ${caseId}`,
        sql`${supportActions.input} ->> 'caseSeq' = ${String(wait.seq)}`,
      ),
    )
    .limit(1);
  if (first) {
    return no(
      'SUPPORT_OWNER_ALREADY_ASKED',
      '/case',
      `case ${caseId} was already put to the owner in the technical channel for this wait, from thread ${first.thread}, at ${first.createdAt.toISOString()}; it is put to him once per escalation, and his reply there or his answer in Forge lands in the case. Close this thread with support.silent and tell him nothing again. Nothing was posted.`,
    );
  }
  return { ok: true, value: { caseId, caseSeq: wait.seq } };
}

/** The asks of `asks` whose case no longer waits on the owner: his answer came another way, so a later message of his answers none of them. */
export async function answeredInForge(asks: readonly ActionRow[]): Promise<Set<string>> {
  const ofCase = asks.flatMap((a) => {
    const id = (a.input as { caseId?: string } | null)?.caseId;
    return id ? [{ ask: a.id, caseId: id }] : [];
  });
  if (ofCase.length === 0) return new Set();
  const waiting = await db
    .select({ id: cases.id })
    .from(cases)
    .where(
      and(
        inArray(cases.id, [...new Set(ofCase.map((c) => c.caseId))]),
        eq(cases.state, 'waiting'),
        eq(cases.waitingOnRole, 'owner'),
      ),
    );
  const still = new Set(waiting.map((w) => w.id));
  return new Set(ofCase.filter((c) => !still.has(c.caseId)).map((c) => c.ask));
}

/**
 * Write the owner's message into the case as his say, as his linked Forge account, so the case goes
 * on exactly as if he had answered on its page. Answers why it was not recorded, or null where it was
 * (ISS-1644): the caller keeps the refusal and says it in words he can act on.
 */
export async function ownerSaysInCase(
  room: RoomRow,
  caseId: string,
  message: { text: string },
  ownerKey: string,
): Promise<string | null> {
  const [row] = await db.select().from(cases).where(eq(cases.id, caseId)).limit(1);
  if (!row) return `case ${caseId} is gone`;
  const { namespace } = await roomAuth(room);
  const owner = await resolveSpeaker(
    { source: 'rocketchat', namespace, externalId: ownerKey },
    row.projectId,
  );
  if (!owner.linked) return ownerSetupStep(row.projectId, 'his answer to the case');
  const gap = await ownerRoleGap(owner.userId, row.projectId);
  if (gap) return gap;
  try {
    // his say is weighed by his own role in the case's project, never by the fence of the room agent's
    // token that carries it (ISS-1744; as `ownerRoleGap`): inside the fence a case of another project
    // than the room's read as CASE_NOT_FOUND and his answer never reached it
    const said = await outsideTokenScope(() =>
      sayInCase({ userId: owner.userId, agency: 'human' }, caseId, {
        as: 'owner',
        body: message.text.trim().slice(0, 8_000) || '(no text)',
      }),
    );
    return said.ok ? null : said.refusals.map((r) => `${r.code}: ${r.detail}`).join('; ');
  } catch (err) {
    logger.error({ err, roomId: room.id, caseId }, 'support: the owner answer reached no case');
    return `recording it failed (${err instanceof Error ? err.message : String(err)})`;
  }
}

/**
 * The owner's reply to an ask that named a case, written into it as his say (`ownerSaysInCase`).
 * Where it cannot be recorded the refusal is kept on the thread and the asking session is told why,
 * to say in its own words; the reason is answered too, for a caller that tells him.
 */
export async function answerCase(
  room: RoomRow,
  ask: ActionRow,
  caseId: string,
  message: { id: string; text: string },
  ownerKey: string,
): Promise<string | null> {
  const why = await ownerSaysInCase(room, caseId, message, ownerKey);
  if (why === null) return null;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: ask.conversationId,
    thread: ask.thread,
    kind: 'refused',
    actorKind: 'core',
    tool: ANSWER,
    output: { code: 'case_answer_unrecorded', caseId, why },
  });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: ask.conversationId,
    thread: ask.thread,
    kind: 'message_in',
    actorKind: 'core',
    input: {
      note: `The owner's answer (message ${message.id}) was not recorded in case ${caseId}: ${why}. The case still waits on him.`,
    },
    externalId: `owner-answer-unrecorded:${ask.id}:${message.id}`,
  });
  return why;
}
