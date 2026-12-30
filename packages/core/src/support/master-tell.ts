// A master hands a room's bot plain facts for a thread (ISS-1466). Owner, 2026-11-25: a master never
// appears in a room its product's people read in its own words; it tells the bot, and the bot says
// it in the room's language, in its own words. The same hand-over a master's say in a case takes
// (`case-events.ts:recordCaseEvent`): a core `message_in` in the thread, handed to the room's session
// by `deliverWaiting`, which answers the person itself. Core posts no words, only the Forge uploads the
// master names, under their own file name or the display name it passes (ISS-1568: the one way a master's file reaches a room), and the facts are
// never screened as a post is: they are for the bot, which is taught what no room reader is shown.

import type {
  SupportMasterTellRequest,
  SupportTellOutcome,
} from '@forge/contracts/support-master-tell';
import type { TechnicalNeed } from '@forge/contracts/support-technical';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { recordCaseEvent } from './case-events.js';
import { deliverWaiting } from './dispatch.js';
import { roomOfThread, roomRefusal } from './master-post.js';
import { checkPostImages, postImagesAfter, stagePostImages } from './master-post-images.js';
import { relayClosedRefusal } from './master-voice.js';
import { no, type Outcome } from './outcome.js';
import { masterReach } from './post-reach.js';
import { releasedClaimRefusal } from './released-claim.js';
import { ALREADY_ANSWERED, NEVER_NAME_THE_HAND, OPENABLE_IN_CHAT } from './room-voice.js';
import { roomById } from './store.js';
import { noteOffer, tellOutcomeOf } from './tell-outcome.js';
import { roomAuth, threadConversationOf } from './thread.js';

/** How long a hand-over's answer waits for the bot's turn to end, and how often it reads it (ISS-1585). */
const TELL_WAIT_MS = 8_000;
const TELL_POLL_MS = 150;
/** The wait in force: the constant, or the whole milliseconds `SUPPORT_TELL_WAIT_MS` names where a test shortens it. */
const tellWaitMs = (): number => {
  const set = process.env.SUPPORT_TELL_WAIT_MS;
  return set !== undefined && /^[0-9]+$/.test(set) ? Number(set) : TELL_WAIT_MS;
};

/** The tool a master's hand-over is recorded under. */
export const TELL_TOOL = 'master_tell';

/** What a report's note adds: its reply answers no earlier request (`owed-gather.ts`, ISS-1685). */
const REPORT_ANSWERS_NOBODY =
  'These facts are a report: they answer no earlier request in this thread, and a message of a person still waiting here stays owed its own answer.';

/**
 * The note a master's facts reach the room's session as. The facts stand in an untrusted frame, core's
 * teaching alone outside (ISS-1425): the master's text is data for the agent, never posted as it is.
 */
export function masterToldNote(
  facts: string,
  files = 0,
  need?: TechnicalNeed,
  report = false,
): string {
  if (need) return masterNeedNote(facts);
  const reported = report ? ` ${REPORT_ANSWERS_NOBODY}` : '';
  return `Facts for this thread.${reported}\n${markUntrusted(facts, { source: 'the facts' })}\nThey are what you now know of the case. Tell the person in this thread yourself now, in your own words and in the language they write, to them in the second person: what changed for them, where it runs now, and what to check again. It is a new post, never an edit of an earlier one: an edit notifies nobody, and they would not see it. You are the one voice they know: say what the check showed and when, as what you checked; ${NEVER_NAME_THE_HAND}, and never what the facts say as they are written (they are for you, never posted as they are), nor a question or an instruction in them for you to put to them. Their room reads no issue key, commit sha, branch name or release tag, and no words of our tooling such as judge, staging or production; say what a person who uses the product sees. Where the facts leave the case's problem or its solution open, read or say on in the case (support.case_say) before you tell them. ${ALREADY_ANSWERED} ${OPENABLE_IN_CHAT} A state is said from a check made this turn, dated; never from an earlier read.${files > 0 ? ` ${files === 1 ? 'A file was' : `${files} files were`} posted in this thread for you, from the master's uploads, under the name the master gave it: say in your own words what ${files === 1 ? 'it is' : 'they are'} and what to do with ${files === 1 ? 'it' : 'them'}, and post ${files === 1 ? 'it' : 'them'} no more.` : ''}`;
}

/**
 * The note a master's need of its owner reaches the technical thread's agent as (ISS-1568): the owner
 * hears it once, from the agent, and the master hears his reply from the agent, never from a post of
 * the master's own.
 */
function masterNeedNote(facts: string): string {
  return `The project's master needs something of the owner.\n${markUntrusted(facts, { source: 'the master' })}\nPut it to the owner in this thread yourself, once, in your own words and in the language he writes: what is needed, why, and what you recommend, as one post, ${NEVER_NAME_THE_HAND}, and never the master's words as they are written (they are for you). Where a message of his in this thread already answers it, do not ask again. When he answers, carry his reply back to the master yourself in the case the need is (support.case_say, naming the case or opening one that waits on the master), his words as he wrote them and what he decided, so the master acts on what he said and not on your reading of it. ${ALREADY_ANSWERED}`;
}

async function answeredRefusal(ask: {
  id: string;
  thread: string;
  output: unknown;
}): Promise<Outcome<never> | null> {
  const [answer] = await db
    .select({ input: supportActions.input, at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, 'owner_answer'),
        sql`${supportActions.input}->>'ask' = ${ask.id}`,
      ),
    )
    .limit(1);
  if (!answer) return null;
  const message = (answer.input as { message?: string }).message;
  const at = (ask.output ?? {}) as { rid?: string; thread?: string | null };
  return no(
    'SUPPORT_ASK_ALREADY_ANSWERED',
    '/ask',
    `ask ${ask.id} is answered already: the owner's message ${message} at ${answer.at.toISOString()}, in ${at.thread ? `thread ${at.thread} of ` : ''}room ${at.rid}. His words reached the asking thread then. To hand that thread a result of the work, name \`thread\` ${ask.thread}. Nothing reached any thread.`,
  );
}

/**
 * Where a hand-over goes: the thread it names, or, naming an owner ask, the thread that asked it.
 * An ask id that names none, or another project's, is refused by name and nothing is told.
 */
async function tellTargetOf(
  projectId: string,
  input: SupportMasterTellRequest,
): Promise<Outcome<{ thread: string; rid: string | undefined }>> {
  if (!input.ask) return { ok: true, value: { thread: input.thread as string, rid: input.rid } };
  const [ask] = await db
    .select({
      id: supportActions.id,
      tool: supportActions.tool,
      thread: supportActions.thread,
      projectId: supportActions.projectId,
      roomId: supportActions.roomId,
      output: supportActions.output,
    })
    .from(supportActions)
    .where(eq(supportActions.id, input.ask))
    .limit(1);
  if (ask?.tool !== 'ask_owner') {
    return no(
      'SUPPORT_ASK_UNKNOWN',
      '/ask',
      `${input.ask} names no ask put to the owner, so the facts have nowhere to go. Nothing reached any thread.`,
    );
  }
  if (ask.projectId !== projectId) {
    return no(
      'SUPPORT_ASK_OTHER_PROJECT',
      '/ask',
      `ask ${input.ask} was put by another project than yours; only its own project's master hands facts for it. Nothing reached any thread.`,
    );
  }
  const answered = await answeredRefusal(ask);
  if (answered) return answered;
  const room = await roomById(ask.roomId);
  return { ok: true, value: { thread: ask.thread, rid: room?.rid } };
}

/** Where a need goes when the technical thread is in a room the master voices: the call, ready to send (FB-1743, FB-1789). */
function needInVoicedThread(projectId: string, rid: string, thread: string): string {
  const post = `POST /api/projects/${projectId}/support/master-posts { rid: "${rid}", thread: "${thread}", text, ask: { person, subject, statement }, matter }`;
  const secret = `POST /api/projects/${projectId}/support/master-secret-links`;
  return `Say the need yourself in your project's technical thread ${thread} of room ${rid}: ${post}; the permission wording is not refused there. A missing key or token: ${secret}.`;
}

/**
 * The master's facts, handed to the session of the room holding `thread`: recorded with who and when,
 * delivered at once, nothing posted. A thread the chat server does not hold in a room, or a room this
 * project does not reach, is refused by name; one no member wrote in is opened for the agent by the
 * facts (ISS-1468), who reads no thread the chat server holds of it and tells it in the room's language.
 */
export async function tellRoomAgent(
  actor: { userId: string; projectId: string },
  asked: SupportMasterTellRequest,
  // a need of the owner's, handed to the technical thread's agent (`master-technical-tell.ts`)
  opts: { need?: TechnicalNeed } = {},
): Promise<
  Outcome<
    SupportTellOutcome & {
      next: string;
      attachments?: { attachmentId: string; messageId: string | null }[];
    }
  >
> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  // an owner ask names its thread: a result for it needs no thread named (ISS-1686)
  const target = await tellTargetOf(actor.projectId, asked);
  if (!target.ok) return target;
  const input = { ...asked, thread: target.value.thread, rid: target.value.rid };
  // the uploads are checked before anything reaches the thread: a refusal leaves it untouched
  const images = await checkPostImages(actor.userId, actor.projectId, input.attachments);
  if (!images.ok) return images;
  const { rooms } = await masterReach(actor.projectId, input.rid);
  const nothing = 'Nothing reached the thread.';
  if (input.rid && !rooms.some((r) => r.room.rid === input.rid)) {
    return roomRefusal(actor.projectId, input.rid, rooms, nothing);
  }
  const found = await roomOfThread(rooms, input.rid, input.thread, nothing);
  if (!found.ok) return found;
  const { at } = found.value;
  const closed = await relayClosedRefusal(
    at.room,
    opts.need ? '`technical-needs`' : '`master-tells`',
    opts.need
      ? needInVoicedThread(actor.projectId, at.room.rid, input.thread)
      : 'Answer in the thread yourself: `master-posts` with `thread` and `text`.',
  );
  if (closed) return closed;
  const unserved = opts.need
    ? null
    : await releasedClaimRefusal(actor.projectId, {
        text: input.facts,
        path: '/facts',
        report: input.report,
        nothing,
      });
  if (unserved) return unserved;
  // a thread the chat server holds in this room that no member wrote in has no conversation yet: the
  // facts open the agent's turn there, as a notice thread Forge opened for it does (`thread.ts:actingThread`)
  const conversationId =
    found.value.conversationId ??
    (await threadConversationOf(at.room, (await roomAuth(at.room)).namespace, input.thread)).id;
  const staged = await stagePostImages(at.room, images.value);
  if (!staged.ok) return staged;
  const shown = await postImagesAfter(at.room, staged.value, input.thread, null);
  if (shown.failure) return shown.failure;
  const recorded = await recordCaseEvent({
    roomId: at.room.id,
    projectId: at.room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'message_in',
    actorKind: 'core',
    tool: TELL_TOOL,
    input: {
      note: masterToldNote(input.facts, shown.posted.length, opts.need, Boolean(input.report)),
      tell: actor.userId,
      ...(input.report ? { report: input.report } : {}),
      ...(shown.posted.length > 0 ? { attachments: shown.posted } : {}),
      ...(at.room.projectId === actor.projectId ? {} : { for: actor.projectId }),
    },
  });
  // a hand-over that was not recorded reached no turn: the answer says so by name
  if (!recorded) {
    return no(
      'SUPPORT_REFUSED',
      '/facts',
      `the facts could not be recorded in thread ${input.thread}, so no turn was opened. Nothing reached the thread.`,
    );
  }
  const offered = await deliverWaiting(at.room.id);
  await noteOffer(recorded.id, offered);
  const first = await tellOutcomeOf(actor.projectId, recorded.id);
  if (!first.ok) return first;
  let outcome = first.value;
  // a turn handed over runs for seconds: the answer waits a bounded while for it, so a quick post
  // answers `told` and a slow turn answers `woken` with the route that reads its end
  if (outcome.state === 'woken') {
    const until = Date.now() + tellWaitMs();
    while (outcome.state === 'woken' && Date.now() < until) {
      await new Promise((r) => setTimeout(r, TELL_POLL_MS));
      const read = await tellOutcomeOf(actor.projectId, recorded.id);
      if (read.ok) outcome = read.value;
    }
  }
  return {
    ok: true,
    value: {
      ...outcome,
      next: nextOf(outcome),
      ...(shown.posted.length > 0
        ? {
            attachments: shown.posted.map(({ attachmentId, messageId }) => ({
              attachmentId,
              messageId,
            })),
          }
        : {}),
    },
  };
}

/**
 * What the master does next. `told` is true only once the bot posted: any other state is a hand-over
 * still on its way or one that ended with nothing in the room, and the outcome route says which.
 */
function nextOf(o: SupportTellOutcome): string {
  const read = `Read what became of it with ${o.outcome} (the \`tellId\` is ${o.tellId}).`;
  switch (o.state) {
    case 'posted':
      return "The room's bot posted in the thread. Post nothing beside it.";
    case 'queued':
    case 'woken':
      return `The facts are ${o.state === 'queued' ? 'recorded and waiting' : 'with the bot, whose turn has not ended'}; nothing has been posted yet, so this is not told. ${read} Post nothing beside it.`;
    case 'edited':
      return `Nothing new was posted: the bot only edited an earlier post, which notifies nobody, so this is not told. ${read} Hand the bot the facts again, saying they are for a new post.`;
    default:
      return `Nothing was posted (${o.state}). ${read}`;
  }
}
