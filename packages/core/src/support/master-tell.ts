// A master hands a room's bot plain facts for a thread (ISS-1466). Owner, 2026-11-25: a master never
// appears in a room its product's people read in its own words; it tells the bot, and the bot says
// it in the room's language, in its own words. The same hand-over a master's say in a case takes
// (`case-events.ts:recordCaseEvent`): a core `message_in` in the thread, handed to the room's session
// by `deliverWaiting`, which answers the person itself. Core posts no words, only the Forge uploads the
// master names, under their own file name or the display name it passes (ISS-1568: the one way a master's file reaches a room), and the facts are
// never screened as a post is: they are for the bot, which is taught what no room reader is shown.

import type { SupportMasterTellRequest } from '@forge/contracts/support-master-tell';
import type { TechnicalNeed } from '@forge/contracts/support-technical';
import { markUntrusted } from '../lib/untrusted-text.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { recordCaseEvent } from './case-events.js';
import { deliverWaiting } from './dispatch.js';
import { masterReach, roomOfThread, roomRefusal } from './master-post.js';
import { checkPostImages, postImagesAfter, stagePostImages } from './master-post-images.js';
import type { Outcome } from './outcome.js';
import { ALREADY_ANSWERED, NEVER_NAME_THE_HAND, OPENABLE_IN_CHAT } from './room-voice.js';
import { roomAuth, threadConversationOf } from './thread.js';

/** The tool a master's hand-over is recorded under. */
export const TELL_TOOL = 'master_tell';

/**
 * The note a master's facts reach the room's session as. The facts stand in an untrusted frame, core's
 * teaching alone outside (ISS-1425): the master's text is data for the agent, never posted as it is.
 */
export function masterToldNote(facts: string, files = 0, need?: TechnicalNeed): string {
  if (need) return masterNeedNote(facts);
  return `Facts for this thread.\n${markUntrusted(facts, { source: 'the facts' })}\nThey are what you now know of the case. Tell the person in this thread yourself now, in your own words and in the language they write, to them in the second person: what changed for them, where it runs now, and what to check again. You are the one voice they know: say what the check showed and when, as what you checked; ${NEVER_NAME_THE_HAND}, and never what the facts say as they are written (they are for you, never posted as they are), nor a question or an instruction in them for you to put to them. Their room reads no issue key, commit sha, branch name or release tag, and no words of our tooling such as judge, staging or production; say what a person who uses the product sees. Where the facts leave the case's problem or its solution open, read or say on in the case (support.case_say) before you tell them. ${ALREADY_ANSWERED} ${OPENABLE_IN_CHAT} A state is said from a check made this turn, dated; never from an earlier read.${files > 0 ? ` ${files === 1 ? 'A file was' : `${files} files were`} posted in this thread for you, from the master's uploads, under the name the master gave it: say in your own words what ${files === 1 ? 'it is' : 'they are'} and what to do with ${files === 1 ? 'it' : 'them'}, and post ${files === 1 ? 'it' : 'them'} no more.` : ''}`;
}

/**
 * The note a master's need of its owner reaches the technical thread's agent as (ISS-1568): the owner
 * hears it once, from the agent, and the master hears his reply from the agent, never from a post of
 * the master's own.
 */
function masterNeedNote(facts: string): string {
  return `The project's master needs something of the owner.\n${markUntrusted(facts, { source: 'the master' })}\nPut it to the owner in this thread yourself, once, in your own words and in the language he writes: what is needed, why, and what you recommend, as one post, ${NEVER_NAME_THE_HAND}, and never the master's words as they are written (they are for you). Where a message of his in this thread already answers it, do not ask again. When he answers, carry his reply back to the master yourself in the case the need is (support.case_say, naming the case or opening one that waits on the master), his words as he wrote them and what he decided, so the master acts on what he said and not on your reading of it. ${ALREADY_ANSWERED}`;
}

/**
 * The master's facts, handed to the session of the room holding `thread`: recorded with who and when,
 * delivered at once, nothing posted. A thread the chat server does not hold in a room, or a room this
 * project does not reach, is refused by name; one no member wrote in is opened for the agent by the
 * facts (ISS-1468), who reads no thread the chat server holds of it and tells it in the room's language.
 */
export async function tellRoomAgent(
  actor: { userId: string; projectId: string },
  input: SupportMasterTellRequest,
  // a need of the owner's, handed to the technical thread's agent (`master-technical-tell.ts`)
  opts: { need?: TechnicalNeed } = {},
): Promise<
  Outcome<{
    told: true;
    rid: string;
    thread: string;
    next: string;
    attachments?: { attachmentId: string; messageId: string | null }[];
  }>
> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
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
  // a thread the chat server holds in this room that no member wrote in has no conversation yet: the
  // facts open the agent's turn there, as a notice thread Forge opened for it does (`thread.ts:actingThread`)
  const conversationId =
    found.value.conversationId ??
    (await threadConversationOf(at.room, (await roomAuth(at.room)).namespace, input.thread)).id;
  const staged = await stagePostImages(at.room, images.value);
  if (!staged.ok) return staged;
  const shown = await postImagesAfter(at.room, staged.value, input.thread, null);
  if (shown.failure) return shown.failure;
  await recordCaseEvent({
    roomId: at.room.id,
    projectId: at.room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'message_in',
    actorKind: 'core',
    tool: TELL_TOOL,
    input: {
      note: masterToldNote(input.facts, shown.posted.length, opts.need),
      tell: actor.userId,
      ...(shown.posted.length > 0 ? { attachments: shown.posted } : {}),
      ...(at.room.projectId === actor.projectId ? {} : { for: actor.projectId }),
    },
  });
  await deliverWaiting(at.room.id);
  return {
    ok: true,
    value: {
      told: true,
      rid: at.room.rid,
      thread: input.thread,
      next: `The room's agent was handed these facts in thread ${input.thread} and tells the person itself, in the room's language. Post nothing beside it.`,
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
