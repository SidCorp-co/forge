// What the stand-in chat server (`support-chat-server.ts`) does with lines and files already held:
// a member's upload served to the bot, and the bot's own line changed or removed (ISS-1238).

import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { BotLine } from './support-chat-server.js';

/** `/file-upload/<id>/<name>`: a member's upload, as Rocket.Chat serves it to the bot (ISS-1010). */
export function serveUpload(
  uploads: ReadonlyMap<string, { bytes: Buffer; mime: string; status?: number }>,
  reads: string[],
  path: string,
  res: ServerResponse,
): void {
  const id = path.split('/')[2] ?? '';
  reads.push(id);
  const file = uploads.get(id);
  if (!file || file.status) {
    res.writeHead(file?.status ?? 404);
    res.end();
    return;
  }
  res.writeHead(200, {
    'content-type': file.mime,
    'content-length': String(file.bytes.byteLength),
  });
  res.end(file.bytes);
}

/**
 * `chat.update` or `chat.delete` (by `path`) of one of the bot's lines in the room it names: the line
 * takes the new text, or leaves `lines` for `deleted` (ISS-1238).
 */
export function changeLine(
  lines: (BotLine & { rid: string })[],
  deleted: BotLine[],
  path: string,
  body: Record<string, unknown>,
): [number, unknown] {
  const at = lines.findIndex((l) => l.id === body.msgId && l.rid === body.roomId);
  const line = lines[at];
  if (!line) return [400, { success: false, error: 'error-message-not-found' }];
  if (path.endsWith('chat.update')) line.text = String(body.text);
  else deleted.push(...lines.splice(at, 1));
  return [200, { success: true, message: { _id: line.id } }];
}

/** A file held for the bot by `rooms.media`, posted by nobody until it is confirmed. */
export type HeldMedia = { rid: string; name: string; mime: string; bytes: Buffer };

/** `rooms.media/:rid`: the file held for the bot, posted by nobody until it is confirmed. */
export async function stageMedia(
  media: Map<string, HeldMedia>,
  refused: boolean,
  rid: string,
  raw: Buffer,
  type: string,
): Promise<[number, unknown]> {
  if (refused) return [400, { success: false, error: 'error-file-too-large' }];
  const form = await new Response(new Uint8Array(raw), {
    headers: { 'content-type': type },
  }).formData();
  const file = form.get('file');
  if (!(file instanceof Blob)) return [400, { success: false, error: 'No file uploaded' }];
  const id = `F${randomUUID().slice(0, 12)}`;
  const bytes = Buffer.from(await file.arrayBuffer());
  media.set(id, { rid, name: (file as File).name, mime: file.type, bytes });
  return [200, { success: true, file: { _id: id, url: `/file-upload/${id}/x` } }];
}

/** `rooms.mediaConfirm/:rid/:fileId`: the held file posted as the bot's next message, in `tmid` where given. */
export function confirmMedia(
  held: { media: ReadonlyMap<string, HeldMedia>; lines: BotLine[]; nextId: () => string },
  rid: string,
  fileId: string,
  tmid: unknown,
): [number, unknown] {
  const file = held.media.get(fileId);
  if (!file || file.rid !== rid) return [400, { success: false, error: 'invalid-file' }];
  const { name, mime, bytes } = file;
  const id = held.nextId();
  const line = { id, rid, text: '', tmid: typeof tmid === 'string' ? tmid : null };
  held.lines.push({
    ...line,
    attachments: [],
    file: { name, mime, bytes },
    at: Date.now(),
  } as BotLine);
  return [200, { success: true, message: { _id: id } }];
}

export function serveHistory(
  history: readonly Record<string, unknown>[],
  url: URL,
  notFound: string | null,
): [number, Record<string, unknown>] {
  const rid = url.searchParams.get('roomId') ?? '';
  if (rid === notFound) return [400, { success: false, errorType: 'error-room-not-found' }];
  const oldest = url.searchParams.get('oldest') ?? '';
  const latest = url.searchParams.get('latest');
  const messages = history
    .filter((m) => m.rid === rid && String(m.ts) > oldest && (!latest || String(m.ts) < latest))
    .sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
    .slice(0, Number(url.searchParams.get('count') ?? '50'));
  return [200, { success: true, messages }];
}
