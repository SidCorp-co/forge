// A run's or a master's parked question, handed to the project's channel agent as a task (ISS-873;
// owner ruling agent-is-the-voice). Core posts nothing: it writes the round and what the record holds
// about it into a record of the agent's rooms, under a thread no member wrote in, and hands it to the
// agent. The agent answers it from the record (`answer_question` with `source`), and nothing is
// posted; or, only where the owner is truly needed, asks once with `ask_owner` for a case waiting on him, from that thread,
// which posts in the project's technical channel and nowhere else (ISS-1246). The owner's reply there
// reaches that thread; his message is cited back with `answer_question` and `message`, and recorded
// as theirs.

import type { SupportAnswerQuestionRequest } from '@forge/contracts/support-channel';
import { and, asc, eq } from 'drizzle-orm';
import { answerFromRecord, type ChannelAgentRound, resolveSpeaker } from '../assistant/index.js';
import { outsideTokenScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { agentQuestions, isChoiceStep } from '../db/schema-questions.js';
import { supportActions } from '../db/schema-support.js';
import { isRefusal } from '../lib/refusal.js';
import { namedHolders } from '../permissions/index.js';
import { answerAs } from '../questions/index.js';
import { memberMessage } from './channel-store.js';
import { recordDecidersWords, takesWordsOutside } from './decider-words.js';
import { granters } from './grants.js';
import { type KeptAnswer, keepOwnerAnswer, ownerRoleGap, ownerSetupStep } from './kept-answers.js';
import { no, type Outcome } from './outcome.js';
import { ownerForProject } from './owner-of-thread.js';
import { ownerOwedQuestion } from './owner-owed.js';
import { chatIdsOf } from './product-decider-delivery.js';
import type { Refusal } from './refusals.js';
import { isQuestionThread } from './rules.js';
import { namingStep } from './setup-step.js';
import { insertAction, type RoomRow } from './store.js';
import { citableRoomOf } from './technical-thread-room.js';
import { roomAuth } from './thread.js';

const ANSWER = 'answer_question';

/** The questions door's own refusals (`QUESTION_NOT_OPEN`, …), passed on to the agent by name. */
const passedOn = <T>(
  refusals: readonly { code: string; path: string; detail: string }[],
): Outcome<T> => ({
  ok: false,
  refusals: refusals as unknown as Refusal[],
});

/**
 * A parked question is handed to no room agent any more (ISS-2027): the project's channel agent is
 * retired and its master answers through the questions door, so a round is handed to nobody here and
 * the caller reads `none`.
 */
export async function handQuestionToChannelAgent(
  _r: ChannelAgentRound,
): Promise<'none' | 'handed'> {
  return 'none';
}

/** The question a `question-` thread of this room was handed, or null. */
export async function handedQuestion(
  room: RoomRow,
  thread: string,
): Promise<{ questionId: string; round: number } | null> {
  const [row] = await db
    .select({ input: supportActions.input })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
      ),
    )
    .orderBy(asc(supportActions.createdAt))
    .limit(1);
  const input = row?.input as { forgeQuestion?: unknown; round?: unknown } | null | undefined;
  return typeof input?.forgeQuestion === 'string' && typeof input.round === 'number'
    ? { questionId: input.forgeQuestion, round: input.round }
    : null;
}

/** The room of these a `question-` thread was handed in, or null (ISS-1977). */
export async function roomHandedQuestion<R extends { room: RoomRow }>(
  rooms: readonly R[],
  thread: string,
): Promise<R | null> {
  if (!isQuestionThread(thread)) return null;
  for (const at of rooms) if (await handedQuestion(at.room, thread)) return at;
  return null;
}

export const questionUnknown = <T>(thread: string): Outcome<T> =>
  no(
    'SUPPORT_QUESTION_UNKNOWN',
    '/thread',
    `${thread} names no parked question handed to this group; answer the question thread you were handed, or name an open question you were shown as \`forgeQuestion\`. Nothing was recorded or posted.`,
  );

/**
 * The chat account a question of `projectId` is owed by, as `room`'s agent reads it: the owner its
 * own binding names; in an operations room, which names none, the owner the question's project's
 * channel agent binding names (ISS-1347). Null where nobody is named.
 */
export async function owedBy(room: RoomRow, projectId: string): Promise<string | null> {
  return ownerForProject(room, projectId);
}

/**
 * The owner's message the agent cites, from the rooms it may cite (`citableRoomOf`): its own, or its
 * project's technical channel, where he is asked (ISS-1347). Refused by name, naming why, where it
 * is no message there or not his: only the person who owes the question answers it.
 */
export async function ownersCitedMessage(
  room: RoomRow,
  owner: string | null,
  id: string,
): Promise<Outcome<{ text: string; owner: string; byWait: boolean; thread: string; at: Date }>> {
  const where = await citableRoomOf(room, id);
  const said = where.ok ? await memberMessage(where.at.id, id) : null;
  // a binding that names no owner leaves the question's own wait to say who owes it: the writer of
  // the cited message answers it where he is one of them (`answerAsOwner` checks that, then `answerAs`)
  if (!owner && said) {
    return {
      ok: true,
      value: {
        text: said.text ?? '',
        owner: said.authorKey,
        byWait: true,
        thread: said.thread,
        at: said.at,
      },
    };
  }
  if (!owner || !said || said.authorKey !== owner) {
    return no(
      'SUPPORT_ANSWER_NOT_THE_OWNER',
      '/message',
      !owner
        ? `${id} is no member's message in this group or in your project's technical channel, and the binding names no owner: cite the message of the person this question waits on that answers it. Nothing was recorded.`
        : said
          ? `${id} was written by ${said.author ? `@${said.author}` : `account ${said.authorKey}`}, and this question is owed by the owner the binding names; only his own message answers it. Nothing was recorded.`
          : `${id} is no member's message in this group or in your project's technical channel${!where.ok && where.elsewhere ? " (it is in the shared operations room, outside your project's own thread there)" : ''}; cite the owner's own message that answers it. Nothing was recorded.`,
    );
  }
  return {
    ok: true,
    value: { text: said.text ?? '', owner, byWait: false, thread: said.thread, at: said.at },
  };
}

/**
 * Why the writer of a cited message, with no owner named by the binding, is not one the question's
 * wait names as owing it (the project's writers, as `ops-waiting.ts` says them), naming who does owe
 * it and the step that gives the room an owner; null where he is one. A chat account that is no
 * Forge account yet is none of them: nothing is kept for it, since nothing says it is the owner's.
 */
async function waitOwersRefusal(projectId: string, userId: string | null): Promise<string | null> {
  const owers = await namedHolders('project.write', projectId);
  if (userId && owers.some((h) => h.id === userId)) return null;
  const names = owers.map((h) => h.name).join(', ');
  const owing = names
    ? `this question waits on ${names}`
    : "this question waits on the project's writers";
  const account = userId
    ? 'his Forge account is none of them'
    : `his chat account is no Forge account yet, so nothing says who wrote it: ${await namingStep(projectId, 'his')}`;
  return `the binding names no owner, and ${owing}; ${account}. To give this room an owner, name his chat account as \`grants.owner\`: ${await granters(projectId)}. Nothing was recorded.`;
}

/**
 * The cited message, by whoever owes the question: the person it names (`askedOfUserId`, a product
 * decider's, ISS-1978) by any chat account they answer to on this server, else the owner the binding
 * names. A named person's question is never answered by the owner's message, nor the owner's by theirs.
 */
async function citedByWhoOwes(
  room: RoomRow,
  askedOf: string | null,
  projectId: string,
  message: string,
): ReturnType<typeof ownersCitedMessage> {
  if (!askedOf) return ownersCitedMessage(room, await owedBy(room, projectId), message);
  const { namespace } = await roomAuth(room);
  const ids = await chatIdsOf(askedOf, projectId, namespace);
  if (ids.length === 0) {
    return no(
      'SUPPORT_ANSWER_NOT_THE_OWNER',
      '/message',
      'this question names a person who owes it, and none of their chat accounts is linked to their Forge account on this chat server, so no message here is known to be theirs. Nothing was recorded.',
    );
  }
  let last: Awaited<ReturnType<typeof ownersCitedMessage>> | null = null;
  for (const id of ids) {
    const said = await ownersCitedMessage(room, id, message);
    if (said.ok) return said;
    last = said;
  }
  return last as NonNullable<typeof last>;
}

/**
 * Record the owner's cited message as their answer, as the Forge account his chat account is. Where
 * it is none yet, the answer is kept and recorded once it is (ISS-976), and the refusal names who
 * owes that step: never him.
 */
async function answerAsOwner(
  room: RoomRow,
  handed: { questionId: string; round: number },
  input: SupportAnswerQuestionRequest & { message: string },
): Promise<Outcome<{ recorded: true }>> {
  const [q] = await db
    .select({
      steps: agentQuestions.steps,
      projectId: agentQuestions.projectId,
      askedOf: agentQuestions.askedOfUserId,
      origin: agentQuestions.origin,
    })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, handed.questionId))
    .limit(1);
  // the account is resolved where the answer is recorded: a naming holds in its own project alone
  const questionProject = q?.projectId ?? room.projectId;
  const said = await citedByWhoOwes(room, q?.askedOf ?? null, questionProject, input.message);
  if (!said.ok) return said;
  const { owner } = said.value;
  const step = q?.steps.at(-1);
  const words = said.value.text;
  const chosen =
    step && isChoiceStep(step) ? step.options.find((o) => o.id === input.option) : null;
  // an option answered in words carries them: the agent's `answer`, else the owner's own message (FB-606)
  const optionWords = chosen?.takesText ? input.answer?.trim() || words.trim() : '';
  // no option picked and `answer` sent: the words pick none of them, and are the answer themselves
  const outside = Boolean(
    step && !input.option && input.answer && takesWordsOutside(step, q?.origin?.kind),
  );
  if (outside && input.answer?.trim() !== words.trim()) {
    return no(
      'SUPPORT_ANSWER_SOURCE',
      '/answer',
      `words outside the options are the person's own: send \`answer\` exactly as their message holds it, ${JSON.stringify(words.trim())}. Nothing was recorded.`,
    );
  }
  const answer: KeptAnswer | null =
    step && isChoiceStep(step) && !outside
      ? chosen
        ? { kind: 'option', optionId: chosen.id, ...(optionWords ? { text: optionWords } : {}) }
        : null
      : { kind: 'text', text: words.trim() };
  if (!answer || (answer.kind === 'text' && !answer.text)) {
    return no(
      'SUPPORT_ANSWER_SOURCE',
      '/option',
      step && isChoiceStep(step)
        ? `this question is a choice: pass \`option\`, the id of the option the owner's words pick (${step.options.map((o) => o.id).join(', ')}); where they pick none of them, pass no \`option\` and their words, verbatim, as \`answer\`. Nothing was recorded.`
        : "the owner's message carries no words to record. Nothing was recorded.",
    );
  }
  const { namespace } = await roomAuth(room);
  const speaker = await resolveSpeaker(
    { source: 'rocketchat', namespace, externalId: owner },
    questionProject,
  );
  if (said.value.byWait) {
    const who = await waitOwersRefusal(questionProject, speaker.linked ? speaker.userId : null);
    if (who) return no('SUPPORT_ANSWER_NOT_THE_OWNER', '/message', who);
  }
  if (!speaker.linked) {
    if (q && !outside) {
      await keepOwnerAnswer(room, input.thread, {
        questionId: handed.questionId,
        questionProjectId: questionProject,
        round: handed.round,
        message: input.message,
        ownerKey: owner,
        answer,
      });
    }
    return no('SUPPORT_ANSWER_NOT_THE_OWNER', '/message', await ownerSetupStep(questionProject));
  }
  // a naming that holds everywhere lends his own grants: a project he holds no role in refuses
  const gap = await ownerRoleGap(speaker.userId, questionProject);
  if (gap) return no('SUPPORT_ANSWER_NOT_THE_OWNER', '/message', gap);
  try {
    // recorded as his own account, never under the token of the agent that cites him (ISS-1313, ISS-1618)
    const source = outside
      ? await recordDecidersWords({
          questionId: handed.questionId,
          round: handed.round,
          userId: speaker.userId,
          words: words.trim(),
          messageRef: `${room.rid}/${input.message}`,
        })
      : undefined;
    await outsideTokenScope(() =>
      answerAs({
        ...(source ? { source } : {}),
        questionId: handed.questionId,
        answer,
        round: handed.round,
        userId: speaker.userId,
        via: 'assistant',
      }),
    );
  } catch (err) {
    if (isRefusal(err))
      return passedOn(
        err.refusals.map((r) => ({ code: r.code, path: r.path ?? '', detail: r.detail })),
      );
    throw err;
  }
  return { ok: true, value: { recorded: true } };
}

/**
 * A channel agent answers the question it was handed: from the record, citing `source`, or with the
 * owner's message `message`. A person-owed question it was shown, named as `forgeQuestion`, takes the
 * owner's message from any thread of the group (ISS-916). Nothing is posted either way.
 */
export async function answerHandedQuestion(
  room: RoomRow,
  input: SupportAnswerQuestionRequest,
): Promise<Outcome<{ recorded: true }>> {
  if (input.forgeQuestion && !input.message) {
    return no(
      'SUPPORT_ANSWER_SOURCE',
      '/message',
      "a question named by `forgeQuestion` is answered only by the owner's own words: cite his `message`. Nothing was recorded.",
    );
  }
  // a person-owed question named by id takes the owner's message from any thread (ISS-916)
  const owed = input.forgeQuestion ? await ownerOwedQuestion(room, input.forgeQuestion) : null;
  if (owed && !owed.ok) return owed;
  const handed = owed ? owed.value : await handedQuestion(room, input.thread);
  if (!handed) return questionUnknown(input.thread);
  if (Boolean(input.source) === Boolean(input.message)) {
    return no(
      'SUPPORT_ANSWER_SOURCE',
      '/source',
      "name where the answer is, one of the two: `source` (where in the record) or `message` (the owner's message that answers it). Nothing was recorded.",
    );
  }
  const out = input.message
    ? await answerAsOwner(room, handed, { ...input, message: input.message })
    : await answerFromRecord({
        questionId: handed.questionId,
        projectId: room.projectId,
        round: handed.round,
        args: { source: input.source, option: input.option, answer: input.answer },
      }).then(
        (r): Outcome<{ recorded: true }> =>
          r.ok ? { ok: true, value: { recorded: true } } : passedOn(r.refusals),
      );
  if (!out.ok) return out;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: input.thread,
    kind: 'routed',
    actorKind: 'session',
    tool: ANSWER,
    input: { ...input, forgeQuestion: handed.questionId },
  });
  return out;
}

/**
 * A handed question is asked from the thread it was handed in; that it is never put to him twice is
 * `one-raise.ts`'s, for every raise (ISS-873, ISS-1347); where it is posted is the project's
 * technical channel's (ISS-1246).
 */
export async function handedAsk(
  room: RoomRow,
  thread: string,
): Promise<Outcome<{ thread: string; forgeQuestion: string }>> {
  const handed = await handedQuestion(room, thread);
  if (!handed) return questionUnknown(thread);
  return { ok: true, value: { thread, forgeQuestion: handed.questionId } };
}
