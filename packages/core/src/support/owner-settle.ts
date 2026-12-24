// The technical thread's session settles what waits on the owner from his plain message (ISS-1644,
// ISS-1686). His message is an ordinary message of the room: the receiver and the session read it and
// settle what it answers by meaning (ISS-2111; core no longer routes it by its reply line), where a case kept
// waiting on him and every nudge was refused. The session now reads what waits (asking
// room, thread and case, `technical-owes.ts`) and settles it by id, citing his message: the agent
// decides which he meant; core checks only what is kernel input (whose message it is, whose ask,
// whether it still waits) and refuses the rest by name, writing nothing.

import type { SupportAnswerQuestionRequest } from '@forge/contracts/support-channel';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { cases } from '../db/schema-cases.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { orgSiblingProjects } from '../projects/index.js';
import { deliverWaiting } from './dispatch.js';
import { no, type Outcome } from './outcome.js';
import { answerAsk, openAsksOf } from './owner-answer.js';
import { ASK, type AskedAt } from './owner-ask.js';
import { ownerSaysInCase } from './owner-ask-case.js';
import { owedBy, ownersCitedMessage } from './question-task.js';
import { type RoomRow, roomById } from './store.js';
import { projectSlugsOfRecordedThreads } from './thread.js';

export type OwnerSettleInput = Pick<SupportAnswerQuestionRequest, 'thread' | 'message'> & {
  ask?: string | undefined;
  case?: string | undefined;
};

export interface OwnerSettled {
  settled: 'ask' | 'case';
  id: string;
  /** The asking room's thread his answer started a turn in; null for a case, which his say moves. */
  answeredIn: string | null;
  /** Why a part of the record did not take his words, where one did not; tell him once, in his words. */
  unrecorded: string[];
  next: string;
}

const NOTHING = 'Nothing was recorded or settled.';

/**
 * The projects whose technical thread `thread` of the operations room `room` is, or the refusal. A
 * thread two projects record (ISS-2193) is both: an ask or a case of either is settled from it.
 */
async function projectsOfThread(room: RoomRow, thread: string): Promise<Outcome<string[]>> {
  const slugs =
    room.kind === 'operations'
      ? ((await projectSlugsOfRecordedThreads(room)).get(thread) ?? [])
      : [];
  const siblings = slugs.length > 0 ? await orgSiblingProjects(room.projectId) : [];
  const ids = slugs.flatMap((slug) => siblings.find((p) => p.slug === slug)?.id ?? []);
  if (ids.length === 0) {
    return no(
      'SUPPORT_ASK_NOT_HERE',
      '/thread',
      `${thread} is no project's technical thread of this room, so nothing waiting on the owner is settled from it. ${NOTHING}`,
    );
  }
  return { ok: true, value: ids };
}

/**
 * Settle one thing the owner owes, by its id, with his message in this technical thread: an owner ask
 * (`ask`), which starts a turn in the asker's thread as a reply to its line does, or a case waiting on
 * his seat (`case`), which he answers as his own say. An id of another project's, an unknown one, or
 * one that no longer waits is refused by name.
 */
export async function settleOwnerWait(
  room: RoomRow,
  input: OwnerSettleInput,
): Promise<Outcome<OwnerSettled>> {
  if (Boolean(input.ask) === Boolean(input.case)) {
    return no(
      'SUPPORT_ASK_TARGET',
      '/ask',
      `name what his message settles: \`ask\` (an ask id you were shown) or \`case\` (a case id you were shown), one of the two. ${NOTHING}`,
    );
  }
  if (!input.message) {
    return no(
      'SUPPORT_ANSWER_SOURCE',
      '/message',
      `cite the id of his own message that answers it. ${NOTHING}`,
    );
  }
  const projects = await projectsOfThread(room, input.thread);
  if (!projects.ok) return projects;
  // his message is cited as the owner of whichever project of the thread owes it
  let cited = await ownersCitedMessage(
    room,
    await owedBy(room, projects.value[0] as string),
    input.message,
  );
  for (const id of projects.value.slice(1)) {
    if (cited.ok) break;
    cited = await ownersCitedMessage(room, await owedBy(room, id), input.message);
  }
  if (!cited.ok) return cited;
  const { owner, text } = cited.value;
  return input.ask
    ? settleAsk(room, projects.value, { ...input, ask: input.ask }, { key: owner, text })
    : settleCase(room, projects.value, input.case as string, { id: input.message, text }, owner);
}

async function settleAsk(
  room: RoomRow,
  projectIds: readonly string[],
  input: OwnerSettleInput & { ask: string },
  said: { key: string; text: string },
): Promise<Outcome<OwnerSettled>> {
  const [ask] = await db
    .select()
    .from(supportActions)
    .where(eq(supportActions.id, input.ask))
    .limit(1);
  const at = ask?.output as AskedAt | null | undefined;
  if (!ask || ask.tool !== ASK || !at) {
    return no(
      'SUPPORT_ASK_UNKNOWN',
      '/ask',
      `${input.ask} names no ask put to the owner; use an ask id this thread's note showed. ${NOTHING}`,
    );
  }
  if (!projectIds.includes(ask.projectId)) {
    return no(
      'SUPPORT_ASK_OTHER_PROJECT',
      '/ask',
      `ask ${input.ask} was put by another project than this thread's; only this project's asks are settled here. ${NOTHING}`,
    );
  }
  const waiting = (await openAsksOf(room.rid)).some((a) => a.id === ask.id);
  if (!waiting || at.thread !== input.thread) {
    return no(
      'SUPPORT_ASK_ALREADY_ANSWERED',
      '/ask',
      `ask ${input.ask} ${waiting ? 'was put in another thread than this one' : 'is answered already'}; it takes no second answer. ${NOTHING}`,
    );
  }
  const asker = await roomById(ask.roomId);
  if (!asker)
    return no('SUPPORT_ASK_UNKNOWN', '/ask', `the room of ask ${input.ask} is gone. ${NOTHING}`);
  const { taken, unrecorded } = await answerAsk(
    asker,
    ask,
    { id: input.message as string, text: said.text },
    { key: said.key, label: null },
  );
  if (!taken) {
    return no(
      'SUPPORT_ASK_ALREADY_ANSWERED',
      '/message',
      `his message ${input.message} was taken as an answer in the asking room already. ${NOTHING}`,
    );
  }
  await deliverWaiting(asker.id).catch((err) =>
    logger.error({ err, roomId: asker.id }, "support: the owner's answer waits for the next turn"),
  );
  return {
    ok: true,
    value: {
      settled: 'ask',
      id: ask.id,
      answeredIn: ask.thread,
      unrecorded,
      next:
        unrecorded.length > 0
          ? `His words reached the asker's thread, but part of the record did not take them (${unrecorded.join('; ')}). Tell him once, here, in his words, what he or his admins can do; nothing was decided there yet.`
          : "His words reached the asker's thread as his answer, and the person who asked hears it from the agent there. Post nothing more about it here.",
    },
  };
}

async function settleCase(
  room: RoomRow,
  projectIds: readonly string[],
  caseId: string,
  message: { id: string; text: string },
  ownerKey: string,
): Promise<Outcome<OwnerSettled>> {
  const [row] = await db.select().from(cases).where(eq(cases.id, caseId)).limit(1);
  if (!row) {
    return no('SUPPORT_ASK_UNKNOWN', '/case', `${caseId} names no case. ${NOTHING}`);
  }
  if (!projectIds.includes(row.projectId)) {
    return no(
      'SUPPORT_ASK_OTHER_PROJECT',
      '/case',
      `case ${caseId} is another project's than this thread's; only this project's cases are settled here. ${NOTHING}`,
    );
  }
  if (row.state !== 'waiting' || row.waitingOnRole !== 'owner') {
    return no(
      'SUPPORT_ASK_ALREADY_ANSWERED',
      '/case',
      `case ${caseId} does not wait on the owner now (it is ${row.state}); it takes no answer of his. ${NOTHING}`,
    );
  }
  const why = await ownerSaysInCase(room, caseId, message, ownerKey);
  if (why) return no('SUPPORT_ANSWER_NOT_THE_OWNER', '/message', `${why} ${NOTHING}`);
  return {
    ok: true,
    value: {
      settled: 'case',
      id: caseId,
      answeredIn: null,
      unrecorded: [],
      next: 'His words are in the case as his say and it left his seat; it is read there. Post nothing more about it here unless he asked something else.',
    },
  };
}
