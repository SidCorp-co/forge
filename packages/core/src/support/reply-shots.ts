// The shots a room agent's reply posts after its text (ISS-1386): the `picture` of a look the room
// took in the same thread, so the person sees what the agent saw. A picture of a signed-in screen can
// show a person's data, so a reply names only a look of its own room and thread; any other id is
// refused by name, and every shot is checked and staged on the chat server before the text goes out,
// as a master's post's images are (`master-post-images.ts`). A look's picture of a signed-in screen
// on a production environment is refused unless its mark blurred something or the reply names it
// free of a person's data (REQ-135 BC-7): core knows where a look was taken, never what an upload shows.

import { ROOM_IMAGE_MIMES } from '@forge/contracts/support';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { environmentsOf, readProjectDocument } from '../project-config/index.js';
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

interface LookPicture {
  picture: string;
  tool: string | null;
  box: string | null;
  environment: string | null;
  blurred: number;
  signedIn: boolean | null;
}

/** The pictures among `shots` a look or a render of `room` took in `thread` (ISS-1526), with where each was taken. */
async function lookPictures(room: RoomRow, thread: string, shots: readonly string[]) {
  const picture = sql<string>`${supportActions.output}->>'picture'`;
  const rows: LookPicture[] = await db
    .select({
      picture,
      tool: supportActions.tool,
      box: sql<string | null>`${supportActions.input}->>'box'`,
      environment: sql<string | null>`${supportActions.input}->>'environment'`,
      blurred: sql<number>`coalesce((${supportActions.input}->>'blurred')::int, 0)`,
      signedIn: sql<boolean | null>`(${supportActions.output}->>'signedIn')::boolean`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        inArray(supportActions.tool, ['look', 'render']),
        inArray(picture, [...shots]),
      ),
    );
  return new Map(rows.map((r) => [r.picture, r]));
}

/** A look again names only its box: the environment and sign-in are its box's first look's. */
async function firstLooksOf(room: RoomRow, boxes: readonly string[]) {
  const box = sql<string>`${supportActions.input}->>'box'`;
  const rows: { box: string; environment: string; signedIn: boolean | null }[] = await db
    .select({
      box,
      environment: sql<string>`${supportActions.input}->>'environment'`,
      signedIn: sql<boolean | null>`(${supportActions.output}->>'signedIn')::boolean`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.tool, 'look'),
        inArray(box, [...boxes]),
        sql`${supportActions.input} ? 'environment'`,
      ),
    );
  return new Map(rows.map((r) => [r.box, r]));
}

/** The shots that are looks at a signed-in screen of a production environment with nothing blurred. */
async function unmaskedProductionShots(
  room: RoomRow,
  looks: ReadonlyMap<string, LookPicture>,
  cleared: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const open = [...looks.values()].filter(
    (l) => l.tool === 'look' && l.blurred === 0 && !cleared.has(l.picture),
  );
  if (open.length === 0) return new Map();
  const unplaced = open.filter((l) => !l.environment && l.box).map((l) => l.box as string);
  const first = unplaced.length > 0 ? await firstLooksOf(room, unplaced) : new Map();
  const held = await readProjectDocument(room.projectId);
  const production = new Set(
    (held ? environmentsOf(held.document) : [])
      .filter((e) => e.declaration.tier === 'production')
      .map((e) => e.name),
  );
  const out = new Map<string, string>();
  for (const l of open) {
    const from = l.environment ? l : l.box ? first.get(l.box) : undefined;
    if (from?.environment && production.has(from.environment) && from.signedIn === true) {
      out.set(l.picture, from.environment);
    }
  }
  return out;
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
  noPersonData: readonly string[] = [],
): Promise<Outcome<StagedImages>> {
  if (!shots?.length) return { ok: true, value: { images: [], fileIds: [] } };
  const taken = await lookPictures(room, thread, shots);
  const unmasked = await unmaskedProductionShots(room, taken, new Set(noPersonData));
  // a shot that is no look's picture may be a picture Forge already holds as an upload of the
  // project (an issue's, a comment's or a session's), so a room agent shows a file it was handed
  // or that a person attached (ISS-1717 criterion 23); a non-image upload is refused by name
  const items: { target: 'issue' | 'comment' | 'session'; attachmentId: string }[] = [];
  const refusals: ReturnType<typeof refusalOf>[] = [];
  for (const [i, id] of shots.entries()) {
    const environment = unmasked.get(id);
    if (environment) {
      refusals.push(
        refusalOf(
          'SUPPORT_REPLY_SHOT_UNMASKED',
          `/shots/${i}`,
          `${id} is a signed-in screen of ${environment}, a production environment, and its look blurred nothing: look again with mark { blur: [<each name, phone, email and amount tied to a person>] } and post that picture, or, where the screen shows no person's data or seeded sample data only, name it in noPersonData. Nothing was posted`,
        ),
      );
      continue;
    }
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
