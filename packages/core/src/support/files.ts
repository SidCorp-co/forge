// The files a member's message carries besides pictures, and the act that attaches one to an item
// (ISS-1512; owner 2026-12-01, SidCRM room). A docx or pdf posted in a room used to reach the session
// as a bare link it could not open, and nothing carried it anywhere, so the room was told it had been
// received. Now the message's head names each upload (`files`: name, type, size) and `attach_file`
// has core fetch one with the room's bot credential, which the session never holds, and store it as
// the item's own attachment. Every refusal is named; none is answered as received.

import { FEEDBACK_LIMITS } from '@forge/contracts/feedback';
import type { SupportRefusalCode } from '@forge/contracts/support';
import { ROOM_IMAGE_CAPS } from '@forge/contracts/support';
import type { SupportAttachFileRequest } from '@forge/contracts/support-file';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { attachToFiled, rowIn } from '../feedback/index.js';
import {
  type AttachmentFetchFailure,
  fetchAttachment,
  type RocketChatFileRef,
} from '../integrations/rocketchat/index.js';
import { issueIdOfKey, persistIssueAttachment } from '../issues/index.js';
import { env } from '../lib/env.js';
import { isRefusal } from '../lib/refusal.js';
import { namedProject, projectOfKey } from './ops-scope.js';
import { no, type Outcome } from './outcome.js';
import { secretMessages } from './record-pictures.js';
import type { RoomRow } from './store.js';
import { citableRoomOf, technicalThreadOf } from './technical-thread-room.js';
import { roomAuth } from './thread.js';

export type AttachFileActInput = { action: 'attach_file' } & SupportAttachFileRequest;

/** One upload as a `message_in` row's input records it. */
export interface RecordedFile {
  name: string;
  mime: string;
  size?: number;
  ref: string;
}

/** What a message's row records of its non-picture uploads: at most the cap, and how many were left. */
export function recordedFilesOf(files: readonly RocketChatFileRef[] | undefined): {
  files?: RecordedFile[];
  filesOmitted?: number;
} {
  if (!files || files.length === 0) return {};
  const kept = files.slice(0, ROOM_IMAGE_CAPS.perMessage).map(({ name, mime, size, ref }) => ({
    name,
    mime,
    ...(typeof size === 'number' ? { size } : {}),
    ref,
  }));
  const omitted = files.length - kept.length;
  return { files: kept, ...(omitted > 0 ? { filesOmitted: omitted } : {}) };
}

/** The uploads a row's input records, read defensively: a row written before ISS-1512 holds none. */
export function filesOfInput(input: unknown): RecordedFile[] {
  const raw = (input as { files?: unknown } | null)?.files;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((f) => {
    const r = f as Partial<RecordedFile> | null;
    return typeof r?.ref === 'string' && typeof r.mime === 'string'
      ? [
          {
            name: typeof r.name === 'string' ? r.name : 'file',
            mime: r.mime,
            ...(typeof r.size === 'number' ? { size: r.size } : {}),
            ref: r.ref,
          },
        ]
      : [];
  });
}

/**
 * What the session is shown of a message's other uploads, in its head: each one's place, name, type
 * and size, and the one act that carries it to an item. A file Forge cannot read for the session is
 * never one the session may say it received.
 */
export function filesHeadOf(input: unknown, messageId: string | null): Record<string, unknown> {
  const files = filesOfInput(input);
  if (files.length === 0 || !messageId) return {};
  const omitted = (input as { filesOmitted?: unknown }).filesOmitted;
  return {
    files: {
      count: files.length,
      items: files.map((f, i) => ({
        n: i + 1,
        name: f.name.slice(0, 80),
        mime: f.mime,
        ...(typeof f.size === 'number' ? { size: f.size } : {}),
      })),
      read: `support.file_text { message: "${messageId}", n } with n 1..${files.length}: a docx, pdf or text file as its text`,
      attach: `support.attach_file { message: "${messageId}", n, attachTo: "ISS-n" | "FB-n" } with n 1..${files.length}`,
      notOpenable:
        'its link answers 403 to you, so never fetch it; read it with the read act or attach it with the attach act, and say what the act returned or why it was refused; never that you received a file you did not read',
      ...(typeof omitted === 'number' && omitted > 0 ? { omitted } : {}),
    },
  };
}

/** The refusal for an `n` past the uploads a message carries. */
export function noFileAt(count: number, message: string): Outcome<never> {
  return no(
    'SUPPORT_FILE_UNKNOWN',
    '/n',
    count === 0
      ? `message ${message} carries no file besides pictures; a picture is read with support.image`
      : `message ${message} carries ${count} file(s); n is 1..${count}`,
  );
}

const FAILURE: Record<AttachmentFetchFailure, { code: SupportRefusalCode; why: string }> = {
  off_server: {
    code: 'SUPPORT_FILE_OFF_SERVER',
    why: "it is named on another host than the room's chat server, which is never sent the bot's credential",
  },
  too_large: { code: 'SUPPORT_FILE_TOO_LARGE', why: 'it is larger than the item keeps' },
  gone: { code: 'SUPPORT_FILE_GONE', why: 'the chat server no longer holds it' },
  refused: {
    code: 'SUPPORT_FILE_REFUSED',
    why: "the chat server refused the bot's credential for it",
  },
  unreachable: { code: 'SUPPORT_FILE_UNREACHABLE', why: 'the chat server did not hand it over' },
};

/** A member's message of this room (or its project's technical thread) and the uploads its row recorded. */
export async function messageFiles(
  room: RoomRow,
  message: string,
): Promise<{ files: RecordedFile[]; from: RoomRow; at: RoomRow } | null> {
  const where = await citableRoomOf(room, message);
  if (!where.ok) return null;
  const [row] = await db
    .select({ input: supportActions.input })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, where.at.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        eq(supportActions.externalId, message),
      ),
    )
    .limit(1);
  if (!row) return null;
  const channel = (row.input as { technicalChannel?: unknown } | null)?.technicalChannel;
  const technical = typeof channel === 'string' ? await technicalThreadOf(room) : null;
  const from = technical && technical.shared.rid === channel ? technical.shared : where.at;
  return { files: filesOfInput(row.input), from, at: where.at };
}

/**
 * The refusal for a message whose text had a secret filtered (ISS-1327's rule for pictures, ISS-1514
 * for files): none of its uploads is read or attached, named or not, since a file beside a secret may
 * hold it. Null where the message held none.
 */
export async function heldSecretRefusal(
  at: RoomRow,
  message: string,
): Promise<Outcome<never> | null> {
  if (!(await secretMessages(at.id, [message])).has(message)) return null;
  return no(
    'SUPPORT_FILE_HELD_SECRET',
    '/message',
    `message ${message} held a secret Forge filtered, so none of its files is read or attached: a file beside a secret may hold it. Tell the person in your own words, and ask them to post the file again without the secret.`,
  );
}

/** The item `attachTo` names in a project the room reaches: an issue by its key or a feedback by FB-n. */
async function targetOf(
  room: RoomRow,
  attachTo: string,
  slug: string | undefined,
): Promise<Outcome<{ kind: 'issue' | 'feedback'; projectId: string; id: string; key: string }>> {
  const key = attachTo.trim();
  const unknown = (why: string) => no<never>('SUPPORT_FILE_TARGET_UNKNOWN', '/attachTo', why);
  if (/^FB-\d+$/i.test(key)) {
    const project = await namedProject(room, slug);
    if (!project.ok) return { ok: false, refusals: project.refusals };
    const row = await rowIn(db, project.value.id, key).catch(() => null);
    return row
      ? { ok: true, value: { kind: 'feedback', projectId: project.value.id, id: row.id, key } }
      : unknown(`project ${project.value.slug} holds no feedback ${key}`);
  }
  const project = await projectOfKey(room, key, slug);
  if (!project.ok)
    return unknown(project.refusals[0]?.detail ?? `${key} is in no project your room reaches`);
  const id = await issueIdOfKey(key, project.value.id);
  return id
    ? { ok: true, value: { kind: 'issue', projectId: project.value.id, id, key } }
    : unknown(
        `project ${project.value.slug} holds no issue ${key}; name an issue (ISS-n) or a feedback (FB-n) of a project your room reaches`,
      );
}

/** The session attaches upload `n` of a member's message to an issue or feedback of a project its room reaches. */
export async function attachFile(
  room: RoomRow,
  input: AttachFileActInput,
): Promise<Outcome<{ attached: true; item: string; name: string; mime: string; size: number }>> {
  const n = input.n ?? 1;
  const found = await messageFiles(room, input.message);
  if (!found) {
    return no(
      'SUPPORT_MESSAGE_UNKNOWN',
      '/message',
      `neither this room nor this project's technical thread received a member message ${input.message}; name a message you were handed (\`message\`)`,
    );
  }
  const held = await heldSecretRefusal(found.at, input.message);
  if (held) return held;
  const file = found.files[n - 1];
  if (!file) return noFileAt(found.files.length, input.message);
  const target = await targetOf(room, input.attachTo, input.project);
  if (!target.ok) return { ok: false, refusals: target.refusals };
  const item = target.value;
  const cap = item.kind === 'issue' ? env.UPLOADS_MAX_BYTES : FEEDBACK_LIMITS.attachmentBytes;
  const { auth } = await roomAuth(found.from);
  const got = await fetchAttachment(auth, file.ref, cap);
  if (!got.ok) {
    const f = FAILURE[got.why];
    return no(
      f.code,
      '/n',
      `file ${n} of message ${input.message} could not be fetched: ${f.why}${got.status ? ` (it answered ${got.status})` : ''}. It is not attached; tell the person so in your own words, and ask them to post it again if it matters.`,
    );
  }
  const refused = (code: string, detail: string) =>
    no<never>(
      'SUPPORT_FILE_NOT_ATTACHED',
      '/attachTo',
      `${item.key} refused the file (${code}): ${detail}. It is not attached; say so, never that it was received.`,
    );
  if (item.kind === 'issue') {
    try {
      const put = await persistIssueAttachment({
        issueId: item.id,
        name: file.name,
        mime: file.mime,
        bytes: got.bytes,
        uploaderId: room.principalUserId,
        uploaderAgency: 'agent',
      });
      return {
        ok: true,
        value: { attached: true, item: item.key, name: put.name, mime: put.mime, size: put.size },
      };
    } catch (err) {
      if (isRefusal(err)) return refused(err.refusals[0]?.code ?? 'REFUSED', err.message);
      throw err;
    }
  }
  const put = await attachToFiled({
    projectId: item.projectId,
    itemId: item.id,
    uploadedBy: room.principalUserId,
    files: [{ name: file.name, mime: file.mime, contentBase64: got.bytes.toString('base64') }],
  });
  const done = put.attached[0];
  if (!done) {
    const r = put.refused[0]?.refusal;
    return refused(r?.code ?? 'REFUSED', r?.detail ?? 'no reason given');
  }
  return {
    ok: true,
    value: {
      attached: true,
      item: item.key,
      name: done.name,
      mime: file.mime,
      size: got.bytes.byteLength,
    },
  };
}
