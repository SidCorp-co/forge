// The shots a room agent's reply posts after its text (ISS-1386): the `picture` of a look the room
// took in the same thread, so the person sees what the agent saw. A picture of a signed-in screen can
// show a person's data, so a reply names only a look of its own room and thread; any other id is
// refused by name, and every shot is checked and staged on the chat server before the text goes out,
// as a master's post's images are (`master-post-images.ts`).

import { ROOM_IMAGE_MIMES } from '@forge/contracts/support';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { loadAttachment } from '../uploads/index.js';
import {
  checkPostImages,
  type PostedImage,
  postImagesAfter,
  type StagedImages,
  stagePostImages,
} from './master-post-images.js';
import type { Outcome } from './outcome.js';
import { refusalOf } from './refusals.js';
import type { RoomRow } from './store.js';

/** The pictures among `shots` a look or a render of `room` took in `thread` (ISS-1526). */
async function lookPictures(room: RoomRow, thread: string, shots: readonly string[]) {
  const picture = sql<string>`${supportActions.output}->>'picture'`;
  const rows = await db
    .select({ picture })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        inArray(supportActions.tool, ['look', 'render']),
        inArray(picture, [...shots]),
      ),
    );
  return new Set(rows.map((r) => r.picture));
}

/** The upload of the project `id` names, with the kind it is stored under, or null where none holds it. */
async function uploadOf(id: string) {
  // never `session`: that is where a look's own picture lives, and a look of another thread is not this reply's to show
  for (const target of ['issue', 'comment'] as const) {
    const att = await loadAttachment(target, id);
    if (att) return { target, mime: att.mime };
  }
  return null;
}

const atShots = <T>(out: Outcome<T>): Outcome<T> =>
  out.ok
    ? out
    : {
        ...out,
        refusals: out.refusals.map((r) => ({
          ...r,
          path: r.path.replace(/^\/attachments/, '/shots'),
        })),
      };

/** Every shot checked and staged unposted, or every refusal; nothing is posted either way. */
export async function stageReplyShots(
  room: RoomRow,
  thread: string,
  shots: readonly string[] | undefined,
): Promise<Outcome<StagedImages>> {
  if (!shots?.length) return { ok: true, value: { images: [], fileIds: [] } };
  const taken = await lookPictures(room, thread, shots);
  // a shot that is no look's picture may be a picture Forge already holds as an upload of the
  // project (an issue's, a comment's or a session's), so a room agent shows a file it was handed
  // or that a person attached (ISS-1717 criterion 23); a non-image upload is refused by name
  const items: { target: 'issue' | 'comment' | 'session'; attachmentId: string }[] = [];
  const refusals: ReturnType<typeof refusalOf>[] = [];
  for (const [i, id] of shots.entries()) {
    if (taken.has(id)) {
      items.push({ target: 'session', attachmentId: id });
      continue;
    }
    const upload = await uploadOf(id);
    if (!upload) {
      refusals.push(
        refusalOf(
          'SUPPORT_REPLY_SHOT_UNKNOWN',
          `/shots/${i}`,
          `${id} is no picture a look or a render of this room took in thread ${thread}, and no upload Forge holds: name the \`picture\` a support.look or support.render in this thread answered, or the id of an image upload of this project. Nothing was posted`,
        ),
      );
    } else if (!(ROOM_IMAGE_MIMES as readonly string[]).includes(upload.mime)) {
      refusals.push(
        refusalOf(
          'SUPPORT_POST_IMAGE_NOT_AN_IMAGE',
          `/shots/${i}`,
          `${id} is ${upload.mime}, not a picture (${ROOM_IMAGE_MIMES.join(', ')}): a reply's shots are pictures only. Nothing was posted`,
        ),
      );
    } else {
      items.push({ target: upload.target, attachmentId: id });
    }
  }
  if (refusals.length > 0) return { ok: false, refusals };
  // the room's own look took each, on its own project: no reader's grant is asked of it
  const images = await checkPostImages(null, room.projectId, items);
  if (!images.ok) return atShots(images);
  return atShots(await stagePostImages(room, images.value));
}

/** Post the staged shots after the reply's text, in its thread. */
export async function postReplyShots(
  room: RoomRow,
  staged: StagedImages,
  thread: string,
  messageId: string | null,
): Promise<{ posted: PostedImage[]; failure: Outcome<never> | null }> {
  const out = await postImagesAfter(room, staged, thread, messageId);
  return { ...out, failure: out.failure ? atShots(out.failure) : null };
}
