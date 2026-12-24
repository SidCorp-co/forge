// What the master's post door answers (ISS-1985): the post's own answer, with the room's owed items and, where the
// post named none, the plain note `master-voice-asked.ts:owedAfterPost` composes. Core refuses nothing here.

import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import { type Actor, postAsMaster } from './master-post.js';
import { askShapeNote, type OwedInRoom, owedAfterPost } from './master-voice-asked.js';
import { roomMessagesOwed } from './master-voice-owed.js';
import type { Outcome } from './outcome.js';
import { postShapeNote } from './reply-shape.js';

type MasterPostValue = Extract<Awaited<ReturnType<typeof postAsMaster>>, { ok: true }>['value'];

/** The post's answer beside the owed items of the room it went in. */
export async function masterPostAnswer(
  actor: Actor,
  input: SupportMasterPostRequest,
): Promise<Outcome<Omit<MasterPostValue, 'incidents'> & { owed: OwedInRoom[]; note?: string }>> {
  const out = await postAsMaster(actor, input);
  if (!out.ok) return out;
  const owedNow = await roomMessagesOwed(actor.projectId);
  const beside = owedAfterPost(owedNow, out.value, input.asks);
  const { incidents, ...value } = out.value;
  const shapeNote = input.asks
    ? await askShapeNote(input.asks, input.text, input.thread)
    : postShapeNote(input.text);
  // a post settles only the messages it names (ISS-2207): say which stand, where it named none
  const standing = (input.answers ? [] : owedNow).filter(
    (m) => !m.core && m.thread === out.value.thread,
  );
  const namedNone = standing.length
    ? `This post named no message it answers, so it settled none; still owed in this thread: ${standing.map((m) => m.id).join(', ')}. Name those it answers in \`answers\`.`
    : '';
  const note = [...(incidents ?? []), namedNone, value.note, beside.note, shapeNote]
    .filter(Boolean)
    .join(' ');
  return { ok: true, value: { ...value, ...beside, ...(note ? { note } : {}) } };
}
