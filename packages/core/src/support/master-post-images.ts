// The images a master's post carries (ISS-1024), or a PDF (ISS-1238, FB-643: a multi-step guide as
// one file in one message, where pictures alone made it a tall PNG): uploads Forge already stores on an issue, a comment
// or an agent session, read through the uploads module's own lookup, so the caller names an upload by
// the id every attachment list shows and never hands over bytes. Every image is checked and read
// before anything is posted, and staged on the chat server before the text goes out, so a refusal
// leaves the room untouched. Each one then posts after the text, as its own message in the text's
// thread (or the text's top level), with the bot credential core holds and under the upload's own file
// name, or the display name the master passes beside the upload id (ISS-1568, owner, 2026-12-04).

import { createHash } from 'node:crypto';
import {
  ROOM_DOCUMENT_CAPS,
  ROOM_DOCUMENT_MIMES,
  ROOM_IMAGE_CAPS,
  ROOM_IMAGE_MIMES,
} from '@forge/contracts/support';
import type {
  SupportMasterPostAttachment,
  SupportMasterPostCheckoutFile,
  SupportMasterPostItem,
} from '@forge/contracts/support-channel';
import {
  postStagedMedia,
  roomUploadLimit,
  stageRoomMedia,
} from '../integrations/rocketchat/index.js';
import { RefusalError } from '../lib/refusal.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import { loadAttachment, readAttachmentBytes } from '../uploads/index.js';
import { no, type Outcome } from './outcome.js';
import { type Refusal, refusalOf } from './refusals.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';

type Target = SupportMasterPostItem['target'];

/** One image checked for a post: what the record names (a checkout file's id is `sha256:<hex>`), and its bytes. */
export interface PostImage {
  target: Target;
  attachmentId: string;
  path?: string;
  name: string;
  mime: string;
  size: number;
  bytes: Buffer;
}

/** What a post's record names of an image: the upload and where it went, never its bytes. */
export interface PostedImage {
  target: Target;
  attachmentId: string;
  path?: string;
  name: string;
  mime: string;
  size: number;
  messageId: string | null;
}

type PostMime = (typeof ROOM_IMAGE_MIMES)[number] | (typeof ROOM_DOCUMENT_MIMES)[number];

/**
 * Each type a post's file may be, with its cap, what a room calls it and the name it posts under where
 * the upload has none. A PDF or zip goes into a master's post alone: a member's picture the agent
 * reads is never one.
 */
const POST_FILES: Record<PostMime, { cap: number; kind: string; stem: string; ext: string }> = {
  'image/png': { cap: ROOM_IMAGE_CAPS.bytes, kind: 'picture', stem: 'image', ext: 'png' },
  'image/jpeg': { cap: ROOM_IMAGE_CAPS.bytes, kind: 'picture', stem: 'image', ext: 'jpg' },
  'image/gif': { cap: ROOM_IMAGE_CAPS.bytes, kind: 'picture', stem: 'image', ext: 'gif' },
  'image/webp': { cap: ROOM_IMAGE_CAPS.bytes, kind: 'picture', stem: 'image', ext: 'webp' },
  'application/pdf': { cap: ROOM_DOCUMENT_CAPS.bytes, kind: 'PDF', stem: 'document', ext: 'pdf' },
  'application/zip': { cap: ROOM_DOCUMENT_CAPS.bytes, kind: 'zip', stem: 'archive', ext: 'zip' },
  'application/x-zip-compressed': {
    cap: ROOM_DOCUMENT_CAPS.bytes,
    kind: 'zip',
    stem: 'archive',
    ext: 'zip',
  },
};
const fileOf = (mime: string) =>
  Object.hasOwn(POST_FILES, mime) ? POST_FILES[mime as PostMime] : null;
const VALID = `an issue, comment or session upload of this project: a picture (${ROOM_IMAGE_MIMES.join(', ')}) of at most ${ROOM_IMAGE_CAPS.bytes} bytes, or a PDF or zip (${ROOM_DOCUMENT_MIMES.join(', ')}) of at most ${ROOM_DOCUMENT_CAPS.bytes} bytes`;

const namedOf = (item: { target: Target; attachmentId?: string; path?: string }) =>
  item.target === 'checkout'
    ? `checkout file ${item.path}`
    : `${item.target} upload ${item.attachmentId}`;

const PICTURE_EXTS: Record<string, PostMime> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

function pictureMimeOf(bytes: Buffer): PostMime | null {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  const head = bytes.subarray(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  const riff = bytes.subarray(0, 4).toString('latin1') === 'RIFF';
  if (riff && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const CHECKOUT_VALID = `a path relative to the project checkout, with no \`..\` segment, naming a picture (png, jpg, webp or gif) of at most ${ROOM_IMAGE_CAPS.bytes} bytes`;

function outsideCheckout(path: string): string | null {
  if (/^([/\\~]|[A-Za-z]:)/.test(path)) return 'is absolute';
  if ([...path].some((ch) => ch === '\\' || ch.charCodeAt(0) < 0x20))
    return 'holds a backslash or a control character';
  if (path.split('/').some((seg) => seg === '..')) return 'climbs out through `..`';
  return null;
}

function checkCheckoutFile(item: SupportMasterPostCheckoutFile, at: string): PostImage | Refusal {
  const named = namedOf(item);
  const out = outsideCheckout(item.path);
  if (out) {
    return refusalOf(
      'SUPPORT_POST_FILE_OUTSIDE_CHECKOUT',
      at,
      `${named} ${out}, and a master posts only a file inside its checkout; name ${CHECKOUT_VALID}`,
    );
  }
  const bytes = Buffer.from(item.contentBase64, 'base64');
  const ext = item.path.split('.').pop()?.toLowerCase() ?? '';
  const mime = pictureMimeOf(bytes);
  if (!Object.hasOwn(PICTURE_EXTS, ext) || mime === null || PICTURE_EXTS[ext] !== mime) {
    return refusalOf(
      'SUPPORT_POST_IMAGE_NOT_AN_IMAGE',
      at,
      `${named} is ${mime ? `${mime} named .${ext}` : 'no png, jpg, webp or gif by its own bytes'}; name ${CHECKOUT_VALID}`,
    );
  }
  if (bytes.byteLength > ROOM_IMAGE_CAPS.bytes) {
    return refusalOf(
      'SUPPORT_POST_IMAGE_TOO_LARGE',
      at,
      `${named} is ${bytes.byteLength} bytes, over the ${ROOM_IMAGE_CAPS.bytes} a room's picture holds; name ${CHECKOUT_VALID}`,
    );
  }
  return {
    target: 'checkout',
    attachmentId: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    path: item.path,
    name: item.name ?? item.path.split('/').pop() ?? item.path,
    mime,
    size: bytes.byteLength,
    bytes,
  };
}

/** One item checked: the image, or why it cannot go into a room. */
async function checkOne(
  userId: string | null,
  projectId: string,
  item: SupportMasterPostAttachment,
  at: string,
): Promise<PostImage | Refusal> {
  const named = `${item.target} upload ${item.attachmentId}`;
  const att = await loadAttachment(item.target, item.attachmentId);
  if (!att) {
    return refusalOf('SUPPORT_POST_IMAGE_UNKNOWN', at, `no ${named} exists; name ${VALID}`);
  }
  // A room is read by the posting project's people alone, so an upload of another project, however
  // readable to the caller, would carry that project's file to readers who were never let in.
  if (att.projectId !== projectId) {
    return refusalOf(
      'SUPPORT_POST_IMAGE_UNREADABLE',
      at,
      `${named} belongs to another project, and this room is read by this project's people; name ${VALID}`,
    );
  }
  if (userId && !(await can(actorFor(userId), 'project.read', projectResource(att.projectId)))) {
    return refusalOf(
      'SUPPORT_POST_IMAGE_UNREADABLE',
      at,
      `${named} belongs to a project you cannot read; name ${VALID}`,
    );
  }
  const file = fileOf(att.mime);
  if (!file) {
    return refusalOf(
      'SUPPORT_POST_IMAGE_NOT_AN_IMAGE',
      at,
      `${named} is ${att.mime}, neither a picture, a PDF nor a zip a room takes; name ${VALID}`,
    );
  }
  if (att.size > file.cap) {
    return refusalOf(
      'SUPPORT_POST_IMAGE_TOO_LARGE',
      at,
      `${named} is ${att.size} bytes, over the ${file.cap} a room's ${file.kind} holds; name ${VALID}`,
    );
  }
  try {
    const bytes = await readAttachmentBytes(att);
    return { ...item, name: item.name ?? att.name, mime: att.mime, size: bytes.byteLength, bytes };
  } catch (err) {
    if (!(err instanceof RefusalError)) throw err;
    return refusalOf(
      'SUPPORT_POST_IMAGE_FILE_MISSING',
      at,
      `the file of ${named} is missing from storage; attach it again and name the new upload`,
    );
  }
}

/**
 * Every item of a post checked and read, or every item's refusal; nothing is posted either way.
 * `userId` null: core's own post of a file the room itself made (a look's shot, ISS-1386).
 */
export async function checkPostImages(
  userId: string | null,
  projectId: string,
  items: readonly SupportMasterPostItem[] | undefined,
): Promise<Outcome<PostImage[]>> {
  if (!items?.length) return { ok: true, value: [] };
  const checked = await Promise.all(
    items.map((item, i) =>
      item.target === 'checkout'
        ? checkCheckoutFile(item, `/attachments/${i}`)
        : checkOne(userId, projectId, item, `/attachments/${i}`),
    ),
  );
  const refusals = checked.filter((c): c is Refusal => 'code' in c);
  if (refusals.length > 0) {
    return {
      ok: false,
      refusals: refusals.map((r) => ({ ...r, detail: `${r.detail}. Nothing was posted.` })),
    };
  }
  return { ok: true, value: checked as PostImage[] };
}

/** Images on the chat server, not yet posted. */
export interface StagedImages {
  images: readonly PostImage[];
  fileIds: string[];
}

const unposted = <T>(path: string, detail: string): Outcome<T> =>
  no('SUPPORT_POST_IMAGE_UNPOSTED', path, detail);

/** Upload every image into the room unposted, before any line goes out; the first the server refuses ends it. */
export async function stagePostImages(
  room: RoomRow,
  images: readonly PostImage[],
): Promise<Outcome<StagedImages>> {
  if (images.length === 0) return { ok: true, value: { images, fileIds: [] } };
  const { auth } = await roomAuth(room);
  const fileIds: string[] = [];
  // the chat server's own limit, where it names one: a file over it is refused by name, nothing uploaded
  const limit = await roomUploadLimit(auth);
  if (limit !== null) {
    for (const [i, image] of images.entries()) {
      if (image.size > limit) {
        return no(
          'SUPPORT_POST_IMAGE_TOO_LARGE',
          `/attachments/${i}`,
          `${namedOf(image)} is ${image.size} bytes and the chat server's own upload limit is ${limit} bytes; name a smaller file. Nothing was posted.`,
        );
      }
    }
  }
  for (const [i, image] of images.entries()) {
    const file = POST_FILES[image.mime as PostMime];
    // the file's own name (or the master's display name), a neutral one only where it has none
    const name = image.name.trim() || `${file.stem}.${file.ext}`;
    const staged = await stageRoomMedia(auth, room.rid, {
      bytes: image.bytes,
      mime: image.mime,
      name,
    });
    if (!staged.ok) {
      return unposted(
        `/attachments/${i}`,
        `the chat server took no upload of ${namedOf(image)} into ${room.rid}: ${staged.why}. Nothing was posted.`,
      );
    }
    fileIds.push(staged.fileId);
  }
  return { ok: true, value: { images, fileIds } };
}

/**
 * Post the staged images after the text, each in `thread` (null: the room's top level, as the text).
 * Answers what went out; an image the server will not post after the text did is refused naming the
 * text's message and what did go, so the caller knows what the room shows.
 */
export async function postImagesAfter(
  room: RoomRow,
  staged: StagedImages,
  thread: string | null,
  textMessageId: string | null,
): Promise<{ posted: PostedImage[]; failure: Outcome<never> | null }> {
  if (staged.images.length === 0) return { posted: [], failure: null };
  const { auth } = await roomAuth(room);
  const posted: PostedImage[] = [];
  for (const [i, image] of staged.images.entries()) {
    const fileId = staged.fileIds[i] as string;
    const out = await postStagedMedia(auth, room.rid, fileId, thread ?? undefined);
    if (!out.ok) {
      const went = posted.map((p) => p.attachmentId).join(', ') || 'none';
      return {
        posted,
        failure: unposted(
          `/attachments/${i}`,
          `the text was posted as message ${textMessageId ?? '(no id)'} in ${room.rid}, but the chat server would not post ${namedOf(image)} after it: ${out.why}. Images posted: ${went}.`,
        ),
      };
    }
    const { bytes: _bytes, ...named } = image;
    posted.push({ ...named, messageId: out.messageId });
  }
  return { posted, failure: null };
}
