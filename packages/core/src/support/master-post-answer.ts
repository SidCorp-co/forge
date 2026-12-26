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
  const owedBefore = (await roomMessagesOwed(actor.projectId)).filter(
    (m) => !m.core && !m.answeredBy,
  );
  const out = await postAsMaster(actor, input);
  if (!out.ok) return out;
  // the post's own record is stored before this read, so what it settled is already gone from it (FB-836)
  const owedNow = (await roomMessagesOwed(actor.projectId)).filter((m) => !m.answeredBy);
  const beside = owedAfterPost(owedNow, out.value, input.asks);
  const { incidents, ...value } = out.value;
  const shapeNote = input.asks
    ? await askShapeNote(input.asks, input.text, input.thread)
    : postShapeNote(input.text);
  // say which messages the post settled and which stand in its thread (ISS-2207): `answers` names exactly its own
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
  const note = [...(incidents ?? []), settledNote, standingNote, value.note, beside.note, shapeNote]
    .filter(Boolean)
    .join(' ');
  return { ok: true, value: { ...value, ...beside, ...(note ? { note } : {}) } };
}
