import type { AttachmentRefusalCode } from '@forge/contracts/attachments';
import type { Context } from 'hono';
import { refuser } from './refusal.js';

const refuseAttachment = refuser<AttachmentRefusalCode>('ATTACHMENT_REFUSED');

const INERT_MIMES = new Set(['image/svg+xml', 'text/html']);

export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function setInertAttachmentHeaders(
  c: Context,
  mime: string,
  name: string,
  download = false,
): void {
  c.header('Content-Type', mime);
  c.header('X-Content-Type-Options', 'nosniff');
  const inert = INERT_MIMES.has(mime);
  c.header(
    'Content-Disposition',
    contentDisposition(inert || download ? 'attachment' : 'inline', name),
  );
  if (inert) c.header('Content-Security-Policy', "default-src 'none'; sandbox");
}

/**
 * A stored file as an inert download, or 404 ATTACHMENT_FILE_MISSING when its bytes are gone from storage. `download`
 * forces the attachment disposition and forbids caching, for a self-authenticating ticket URL.
 */
export async function sendStoredAttachment(
  c: Context,
  file: { path: string; mime: string; name: string },
  read: (path: string) => Promise<Buffer>,
  opts: { download?: boolean } = {},
): Promise<Response> {
  let buffer: Buffer;
  try {
    buffer = await read(file.path);
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ENOENT') throw err;
    throw refuseAttachment('ATTACHMENT_FILE_MISSING', 'attachment file missing on disk');
  }
  setInertAttachmentHeaders(c, file.mime, file.name, opts.download);
  if (opts.download) c.header('Cache-Control', 'private, no-store');
  return sendBytes(c, buffer);
}

/**
 * The byte span a `Range: bytes=…` header asks of a `size`-byte body: `null` when the header is
 * absent or not a single byte range (the whole body is then the answer, as RFC 9110 allows), or
 * `'unsatisfiable'` when it starts past the end.
 */
export function byteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size) return 'unsatisfiable';
  if (end < start) return null;
  return { start, end };
}

export function storedFileCacheControl(set: string | null): string {
  const directives = (set ?? '')
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);
  if (!directives.some((d) => d.toLowerCase() === 'no-transform')) directives.push('no-transform');
  return directives.join(', ');
}

const EDGE_REWRITTEN = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?=;|$)/i;

export function storedFileContentType(set: string | null): string | null {
  return set && EDGE_REWRITTEN.test(set) ? set.replace(EDGE_REWRITTEN, 'text/plain') : set;
}

/** A stored file's bytes, 206 for a byte range; Cloudflare rewrites HTML even under no-transform, and a text/plain answer carrying a CSP, so HTML goes as text/plain under nosniff with no CSP (ISS-2358). */
export function sendBytes(c: Context, bytes: Uint8Array): Response {
  c.header('Cache-Control', storedFileCacheControl(c.res.headers.get('cache-control')));
  const set = c.res.headers.get('content-type');
  const type = storedFileContentType(set);
  if (type) c.header('Content-Type', type);
  if (type !== set) {
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', undefined);
  }
  c.header('Accept-Ranges', 'bytes');
  const range = byteRange(c.req.header('range'), bytes.length);
  if (range === 'unsatisfiable') {
    c.header('Content-Range', `bytes */${bytes.length}`);
    return c.body(null, 416);
  }
  if (!range) return c.body(new Uint8Array(bytes), 200);
  c.header('Content-Range', `bytes ${range.start}-${range.end}/${bytes.length}`);
  return c.body(new Uint8Array(bytes.subarray(range.start, range.end + 1)), 206);
}
