// Any file a member posts in a room, opened whole by the project's master through core (ISS-2288 c123, FB-1606, FB-1819).

import { ROOM_DOCUMENT_CAPS } from '@forge/contracts/support';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { fetchAttachment } from '../integrations/rocketchat/index.js';
import { FILE_FAILURE, filesOfInput, messageFiles } from './files.js';
import { imagesOfInput } from './images.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';

const DOCUMENT_FETCH_MS = 180_000;

const threadDoor = (rid: string, thread: string, kind: 'files' | 'images', message: string) =>
  `projects/<projectId>/support/master-posts/threads/${thread}/${kind}?rid=${rid}&message=${message}`;

export const fileReadOf = (rid: string, thread: string, message: string, n: number | string) =>
  `forge-runner api '${threadDoor(rid, thread, 'files', message)}&n=${n}' > <path>`;

export const pictureReadOf = (rid: string, thread: string, message: string, n: number | string) =>
  `forge-runner api '${threadDoor(rid, thread, 'images', message)}&n=${n}'`;

/** The call that stores every file of a member's message on the feedback or issue filed from it (ISS-1885). */
export const carryOf = (rid: string, message: string) =>
  `forge-runner api projects/<projectId>/support/master-carries -X POST -d '{"rid":"${rid}","message":"${message}","attachTo":"<FB-n or ISS-n>"}'`;

export interface PostedFileRead {
  message: string;
  n: number;
  count: number;
  name: string;
  mime: string;
  size: number;
  bytes: Buffer;
}

export async function readPostedFile(
  room: RoomRow,
  input: { message: string; n?: number | undefined; thread?: string | undefined },
): Promise<Outcome<PostedFileRead>> {
  const n = input.n ?? 1;
  const found = await messageFiles(room, input.message);
  if (!found || (input.thread && found.thread !== input.thread)) {
    return no(
      'SUPPORT_MESSAGE_UNKNOWN',
      '/message',
      found
        ? `message ${input.message} is not in thread ${input.thread}; name a message of that thread`
        : `this room records no member message ${input.message}; name the \`message\` the thread read lists beside the file`,
    );
  }
  const file = found.files[n - 1];
  if (!file) {
    const pictures = found.images.length;
    return no(
      'SUPPORT_FILE_UNKNOWN',
      '/n',
      found.files.length > 0
        ? `message ${input.message} carries ${found.files.length} file(s) besides pictures; n is 1..${found.files.length}`
        : `message ${input.message} carries no file besides ${pictures > 0 ? `its ${pictures} picture(s), each opened by the images read (\`…/images?message=${input.message}&n=\`)` : 'its text'}`,
    );
  }
  const cap = ROOM_DOCUMENT_CAPS.bytes;
  const place = `file ${n} (${file.name.slice(0, 80)}) of message ${input.message}`;
  const tooLarge = (size: string) =>
    no<PostedFileRead>(
      'SUPPORT_FILE_TOO_LARGE',
      '/n',
      `${place} is ${size}, over the ${cap} bytes Forge keeps for a room document, so it is not read. Tell the person in your own words and ask for a smaller file or a link.`,
    );
  if ((file.size ?? 0) > cap) return tooLarge(`${file.size} bytes`);
  const { auth } = await roomAuth(found.from);
  const got = await fetchAttachment(auth, file.ref, cap, DOCUMENT_FETCH_MS);
  if (!got.ok) {
    if (got.why === 'too_large') return tooLarge('larger than that');
    const f = FILE_FAILURE[got.why];
    return no(
      f.code,
      '/n',
      `${place} could not be read: ${f.why}${got.status ? ` (it answered ${got.status})` : ''}. Tell the person in your own words, and ask them to post it again if it matters.`,
    );
  }
  return {
    ok: true,
    value: {
      message: input.message,
      n,
      count: found.files.length,
      name: file.name,
      mime: file.mime,
      size: got.bytes.byteLength,
      bytes: got.bytes,
    },
  };
}

export interface PostedFile {
  kind: 'file' | 'picture';
  message: string;
  n: number;
  name: string;
  mime: string;
  size?: number;
  from: string;
  at: string;
  read: string;
}

export async function postedInThread(
  rooms: readonly RoomRow[],
  rid: string,
  thread: string,
): Promise<PostedFile[]> {
  if (rooms.length === 0) return [];
  const rows = await db
    .select({
      externalId: supportActions.externalId,
      input: supportActions.input,
      label: supportActions.actorLabel,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const seen = new Set<string>();
  return rows.flatMap((r) => {
    const message = r.externalId;
    if (!message || seen.has(message)) return [];
    seen.add(message);
    const by = { message, from: r.label ?? 'a member', at: r.at.toISOString() };
    return [
      ...filesOfInput(r.input).map((f, i) => ({
        kind: 'file' as const,
        ...by,
        n: i + 1,
        name: f.name.slice(0, 80),
        mime: f.mime,
        ...(typeof f.size === 'number' ? { size: f.size } : {}),
        read: fileReadOf(rid, thread, message, i + 1),
      })),
      ...imagesOfInput(r.input).map((p, i) => ({
        kind: 'picture' as const,
        ...by,
        n: i + 1,
        name: p.name.slice(0, 80),
        mime: p.mime,
        read: pictureReadOf(rid, thread, message, i + 1),
      })),
    ];
  });
}
