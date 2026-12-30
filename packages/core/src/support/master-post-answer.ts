import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import { ChatPostFailed } from '../integrations/rocketchat/index.js';
import { reportFailure } from '../lib/error-tracking.js';
import { type Actor, postAsMaster } from './master-post.js';
import { askShapeNote, type OwedInRoom, owedAfterPost } from './master-voice-asked.js';
import { roomMessagesOwed } from './master-voice-owed.js';
import { isVoiced } from './master-voice-post.js';
import { no, type Outcome } from './outcome.js';
import { masterReach } from './post-reach.js';
import {
  postShapeNote,
  type ReplayVisual,
  roomReplyMaxLines,
  shapeFindingsIn,
} from './reply-shape.js';
import { keepingSent, type SentPost } from './sent-posts.js';
import { untrackedInThread, untrackedTakeNote } from './untracked-take.js';

type MasterPostValue = Extract<Awaited<ReturnType<typeof postAsMaster>>, { ok: true }>['value'];

type MasterPostAnswer = Outcome<
  Omit<MasterPostValue, 'incidents'> & { owed: OwedInRoom[]; note?: string }
>;

/** The post's answer (ISS-1985), never a bare failure once the chat took its words (ISS-2313). */
export async function masterPostAnswer(
  actor: Actor,
  input: SupportMasterPostRequest,
): Promise<MasterPostAnswer> {
  const sent: SentPost[] = [];
  try {
    return await keepingSent(sent, () => answerOf(actor, input));
  } catch (err) {
    const first = sent[0];
    if (first) return failedAfterSend(actor, first, err);
    if (err instanceof ChatPostFailed) return chatRefused(input.rid, err);
    throw err;
  }
}

function chatRefused(rid: string | undefined, err: ChatPostFailed): MasterPostAnswer {
  const why =
    err.status === 401 || err.status === 403
      ? `refused the bot's credential (${err.status}): its account may be deactivated or its token revoked, and a Rocket.Chat admin must restore the bot`
      : `did not take the post (${err.message})`;
  return no(
    'SUPPORT_CHAT_REFUSED_POST',
    '',
    `the chat server${rid ? ` of room ${rid}` : ''} ${why}. Nothing was posted, so the same post sent again once the chat takes it posts once.`,
  );
}

function failedAfterSend(actor: Actor, first: SentPost, err: unknown): MasterPostAnswer {
  reportFailure(err, {
    tags: { door: 'support.master-posts', after: 'chat-send' },
    extra: { projectId: actor.projectId, rid: first.rid, messageId: first.messageId },
  });
  const where = `${first.messageId ? `message ${first.messageId}` : 'a message'} in ${first.rid}${first.thread ? `, thread ${first.thread}` : ''}`;
  return {
    ok: true,
    value: {
      rid: first.rid,
      messageId: first.messageId,
      ...(first.thread ? { thread: first.thread } : {}),
      owed: [],
      note: `The text was posted (${where}), then a step after the send failed and was reported, so the post may not be recorded and settled nothing: do not post it again; name what it answered in \`answers\` on your next post.`,
    },
  };
}

async function findingsFor(
  actor: Actor,
  input: SupportMasterPostRequest,
  rid: string,
  thread: string | undefined,
) {
  const { rooms } = await masterReach(actor.projectId, rid);
  const room = rooms.find((r) => r.room.rid === rid)?.room;
  // a post that carried a picture owes none; one that carried none is told the exact calls that attach one
  const carried: ReplayVisual[] = input.attachments?.length ? ['marked_screenshot', 'diagram'] : [];
  return shapeFindingsIn(input.text, roomReplyMaxLines(room?.kind ?? ''), carried, 'master', {
    projectId: actor.projectId,
    rid,
    thread,
    ...(room ? { voiced: await isVoiced(room) } : {}),
  });
}

async function answerOf(actor: Actor, input: SupportMasterPostRequest): Promise<MasterPostAnswer> {
  const owedBefore = (await roomMessagesOwed(actor.projectId)).filter(
    (m) => !m.core && !m.answeredBy,
  );
  const out = await postAsMaster(actor, input);
  if (!out.ok) return out;
  const owedNow = (await roomMessagesOwed(actor.projectId)).filter((m) => !m.answeredBy);
  const beside = owedAfterPost(owedNow, out.value, input.asks);
  const { incidents, ...value } = out.value;
  const shapeNote = input.asks
    ? await askShapeNote(input.asks, input.text, input.thread)
    : postShapeNote(
        input.text,
        await findingsFor(actor, input, out.value.rid, out.value.thread ?? input.thread),
      );
  const standingIds = new Set(owedNow.map((m) => m.id));
  const settled = owedBefore.filter((m) => !standingIds.has(m.id));
  const standing = owedNow.filter((m) => !m.core && m.thread === out.value.thread);
  const settledNote = settled.length
    ? `This post settled ${settled.map((m) => m.id).join(', ')} (named in \`answers\`).`
    : input.answers && input.promise
      ? 'This post makes a promise, a status whose result is still to come, so the messages it names stay owed until the post with that result names them in `answers`.'
      : input.answers
        ? ''
        : 'This post named no message in `answers`, so it settled none: name the ids it answers to settle them.';
  const standingNote = standing.length
    ? `Still owed in this thread: ${standing.map((m) => m.id).join(', ')}${input.answers ? ' (this post named others in `answers`)' : ' (this post named none)'}.`
    : '';
  const takeNote =
    out.value.thread && !input.tookAsk && !input.promise
      ? untrackedTakeNote(await untrackedInThread(actor.projectId, out.value.rid, out.value.thread))
      : '';
  const note = [
    ...(incidents ?? []),
    settledNote,
    standingNote,
    value.note,
    beside.note,
    shapeNote,
    takeNote,
  ]
    .filter(Boolean)
    .join(' ');
  return { ok: true, value: { ...value, ...beside, ...(note ? { note } : {}) } };
}
