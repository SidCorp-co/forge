// The peer's comments and files, read for the beta port's copy (ISS-1743): every comment on a beta
// issue with its author, time, text and files, the files on the issue itself, and the bytes of one
// file. Every read goes through the peer client's own call, so the timeout, the no-redirect rule and
// the token scrub are the same as the rest of the port's reads.

import { scrubLogText } from '@forge/observability';
import { guardedFetch } from '../../lib/public-egress.js';
import {
  CALL_TIMEOUT_MS,
  COMMENT_PAGE,
  call,
  dateOf,
  isRecord,
  MAX_COMMENT_PAGES,
  type PeerAnswer,
  type PeerForge,
  refuse,
  rowsOf,
  shape,
  str,
} from './client.js';

/** A comment row's replies and children, flattened after it: every comment on the issue in one list. */
function flattenComments(rows: unknown[], into: Record<string, unknown>[]): void {
  for (const row of rows) {
    if (!isRecord(row)) continue;
    into.push(row);
    for (const nested of [row.replies, row.children]) {
      if (Array.isArray(nested)) flattenComments(nested, into);
    }
  }
}

/** Every comment row on one peer issue, replies included, read page by page. */
async function commentRowsOf(
  peer: PeerForge,
  issueId: string,
): Promise<PeerAnswer<Record<string, unknown>[]>> {
  const route = `/issues/${encodeURIComponent(issueId)}/comments`;
  const rows: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const query = `?limit=${COMMENT_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const got = await call(peer, 'GET', `${route}${query}`);
    if (!got.ok) return got;
    const listed = rowsOf(got.value);
    if (!listed) return shape(`/api${route}`, 'comment list');
    flattenComments(listed, rows);
    cursor = isRecord(got.value) ? str(got.value.nextCursor) : null;
    if (!cursor) return { ok: true, value: rows };
  }
  return refuse(
    'PEER_FORGE_TOO_MANY',
    200,
    `GET /api${route} holds more than ${MAX_COMMENT_PAGES * COMMENT_PAGE} comments; this client reads no further`,
  );
}

/** The body of every comment on one peer issue, replies included. */
export async function listPeerCommentBodies(
  peer: PeerForge,
  issueId: string,
): Promise<PeerAnswer<string[]>> {
  const got = await commentRowsOf(peer, issueId);
  if (!got.ok) return got;
  return {
    ok: true,
    value: got.value.map((row) => str(row.body)).filter((b): b is string => b !== null),
  };
}

/** A file a peer holds: its id, its name and media type, its size, and the route its bytes are read from. */
export interface PeerAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** The peer's own download path, as the peer names it (`/api/...`). */
  url: string;
}

/** A comment on a peer issue as the port carries it: who wrote it, when, what it says, and its files. */
export interface PeerComment {
  id: string;
  body: string;
  /** The author's display name; null where the peer names none. */
  authorName: string | null;
  /** When it was written on the peer; null where the peer's row names no readable time. */
  createdAt: Date | null;
  attachments: PeerAttachment[];
}

function attachmentOf(row: unknown): PeerAttachment | null {
  if (!isRecord(row)) return null;
  const id = str(row.id);
  const name = str(row.name);
  const mime = str(row.mime);
  const url = str(row.url);
  const size = typeof row.size === 'number' ? row.size : null;
  if (!id || !name || !mime || !url || size === null) return null;
  return { id, name, mime, size, url };
}

/** Every comment on one peer issue with its author, time, text and files, replies included. */
export async function listPeerComments(
  peer: PeerForge,
  issueId: string,
): Promise<PeerAnswer<PeerComment[]>> {
  const got = await commentRowsOf(peer, issueId);
  if (!got.ok) return got;
  const out: PeerComment[] = [];
  for (const row of got.value) {
    const id = str(row.id);
    const body = str(row.body);
    if (!id || body === null) {
      return shape(`/api/issues/${issueId}/comments`, 'comment with an id and a body');
    }
    const files = Array.isArray(row.attachments) ? row.attachments : [];
    const attachments: PeerAttachment[] = [];
    for (const file of files) {
      const parsed = attachmentOf(file);
      if (!parsed) return shape(`/api/issues/${issueId}/comments`, 'comment attachment');
      attachments.push(parsed);
    }
    out.push({
      id,
      body,
      authorName: isRecord(row.author) ? str(row.author.displayName) : null,
      createdAt: dateOf(row.createdAt),
      attachments,
    });
  }
  return { ok: true, value: out };
}

/** The files attached to one peer issue itself (not to its comments). */
export async function listPeerIssueAttachments(
  peer: PeerForge,
  issueId: string,
): Promise<PeerAnswer<PeerAttachment[]>> {
  const route = `/issues/${encodeURIComponent(issueId)}/attachments`;
  const got = await call(peer, 'GET', route);
  if (!got.ok) return got;
  const listed = rowsOf(got.value);
  if (!listed) return shape(`/api${route}`, 'attachment list');
  const out: PeerAttachment[] = [];
  for (const row of listed) {
    const parsed = attachmentOf(row);
    if (!parsed) return shape(`/api${route}`, 'attachment');
    out.push(parsed);
  }
  return { ok: true, value: out };
}

/**
 * The bytes of one peer file, read from the download path the peer named for it. A file over
 * `maxBytes`, or a path that is not the peer's own `/api/` route, is refused by name, never read.
 */
export async function readPeerAttachmentBytes(
  peer: PeerForge,
  attachment: PeerAttachment,
  maxBytes: number,
): Promise<PeerAnswer<Buffer>> {
  if (!attachment.url.startsWith('/api/')) {
    return refuse(
      'PEER_FORGE_SHAPE',
      0,
      `attachment ${attachment.id} names no peer route (${attachment.url}); its bytes are not read`,
    );
  }
  if (attachment.size > maxBytes) {
    return refuse(
      'PEER_FORGE_ATTACHMENT_TOO_LARGE',
      0,
      `attachment ${attachment.id} is ${attachment.size} bytes; at most ${maxBytes} are carried`,
    );
  }
  const route = attachment.url.slice('/api'.length);
  const url = new URL(`${peer.baseUrl.replace(/\/+$/, '')}/api${route}`);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return refuse('PEER_FORGE_URL_INVALID', 0, `the peer base URL is ${url.protocol}, not http(s)`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), peer.timeoutMs ?? CALL_TIMEOUT_MS);
  const where = `GET ${url.pathname}`;
  try {
    const res = await guardedFetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${peer.token}` },
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      return refuse('PEER_FORGE_REDIRECT', res.status, `${where} answered ${res.status}`);
    }
    if (!res.ok) {
      return refuse(
        `PEER_FORGE_HTTP_${res.status}`,
        res.status,
        scrubLogText(`${where} answered ${res.status}`, [peer.token]),
      );
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) {
      return refuse(
        'PEER_FORGE_ATTACHMENT_TOO_LARGE',
        200,
        `${where} sent ${bytes.length} bytes; at most ${maxBytes} are carried`,
      );
    }
    return { ok: true, value: bytes };
  } catch (err) {
    if (controller.signal.aborted) {
      return refuse('PEER_FORGE_TIMEOUT', 0, `${where} did not answer in time`);
    }
    const reason = err instanceof Error ? err.message : String(err);
    return refuse(
      'PEER_FORGE_UNREACHABLE',
      0,
      scrubLogText(`${where} could not be sent: ${reason}`, [peer.token]),
    );
  } finally {
    clearTimeout(timer);
  }
}
