// The text of a chat upload (ISS-1514; moved out of ISS-1512): a docx, a pdf or a text file a member
// posts is read by core, which fetches it with the room's bot credential the session never holds and
// puts it through the document reader (`lib/document-text.ts`, scrubbed), so the agent that must answer
// about the file has read it. Any other type is handed over as "attach it"; every failure is refused by
// name and none is answered as read.

import type { SupportRefusalCode } from '@forge/contracts/support';
import { SUPPORT_FILE_TEXT_CAPS, type SupportFileTextRequest } from '@forge/contracts/support-file';
import { type AttachmentFetchFailure, fetchAttachment } from '../integrations/rocketchat/index.js';
import { isDocumentMime, readDocumentText } from '../lib/document-text.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import {
  type AttachFileActInput,
  attachFile,
  heldSecretRefusal,
  messageFiles,
  noFileAt,
} from './files.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';

export type FileTextActInput = { action: 'file_text' } & SupportFileTextRequest;

const FAILURE: Record<AttachmentFetchFailure, { code: SupportRefusalCode; why: string }> = {
  off_server: {
    code: 'SUPPORT_FILE_OFF_SERVER',
    why: "it is named on another host than the room's chat server, which is never sent the bot's credential",
  },
  too_large: {
    code: 'SUPPORT_FILE_TOO_LARGE',
    why: `it is larger than the ${SUPPORT_FILE_TEXT_CAPS.bytes} bytes a file is read at`,
  },
  gone: { code: 'SUPPORT_FILE_GONE', why: 'the chat server no longer holds it' },
  refused: {
    code: 'SUPPORT_FILE_REFUSED',
    why: "the chat server refused the bot's credential for it",
  },
  unreachable: { code: 'SUPPORT_FILE_UNREACHABLE', why: 'the chat server did not hand it over' },
};

/** What a read hands back: the file's text, cut to the cap, and whether it was cut or scrubbed. */
export interface FileTextRead {
  message: string;
  n: number;
  count: number;
  name: string;
  mime: string;
  size: number;
  text: string;
  chars: number;
  truncated: boolean;
  redacted: boolean;
}

/** The session reads upload `n` of a member's message in its room or its technical thread as text. */
export async function readFileText(
  room: RoomRow,
  input: SupportFileTextRequest,
): Promise<Outcome<FileTextRead>> {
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
  const mime = file.mime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!isDocumentMime(mime)) {
    return no(
      'SUPPORT_FILE_UNSUPPORTED',
      '/n',
      `file ${n} of message ${input.message} is ${mime || 'of no known type'}, which has no text to read here. Attach it with support.attach_file { message, n, attachTo } where it belongs, and say it is attached; never that you read it.`,
    );
  }
  const { auth } = await roomAuth(found.from);
  const got = await fetchAttachment(auth, file.ref, SUPPORT_FILE_TEXT_CAPS.bytes);
  if (!got.ok) {
    const f = FAILURE[got.why];
    return no(
      f.code,
      '/n',
      `file ${n} of message ${input.message} could not be read: ${f.why}${got.status ? ` (it answered ${got.status})` : ''}. Tell the person in your own words, and ask them to post it again if it matters.`,
    );
  }
  const doc = await readDocumentText(got.bytes, mime);
  if (!doc.ok) {
    return no(
      'SUPPORT_FILE_UNREADABLE',
      '/n',
      `file ${n} of message ${input.message} could not be read: ${doc.reason}. Say so; never answer as if you had read it, and attach it with support.attach_file if it belongs on an item.`,
    );
  }
  const cut = doc.text.slice(0, SUPPORT_FILE_TEXT_CAPS.chars);
  return {
    ok: true,
    value: {
      message: input.message,
      n,
      count: found.files.length,
      name: file.name,
      mime,
      size: got.bytes.byteLength,
      // the file is the writer's: its text rides only inside the data frame
      text: markUntrusted(cut, { source: `chat upload ${file.name}` }),
      chars: doc.text.length,
      truncated: cut.length < doc.text.length,
      redacted: doc.redacted,
    },
  };
}

/** One of the two file acts: attach the upload to an item, or read it as text. */
export const fileAct = (room: RoomRow, input: AttachFileActInput | FileTextActInput) =>
  input.action === 'file_text' ? readFileText(room, input) : attachFile(room, input);
