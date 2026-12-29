// @direct-test-of packages/core/src/lib/attachment-headers.ts
// @direct-test-of packages/core/src/assistant/conversation-attachment-routes.ts
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { sendBytes, sendStoredAttachment, storedFileCacheControl } from './attachment-headers.js';

// Cloudflare rewrites stored HTML even under no-transform, and a text/plain answer carrying a CSP; sendBytes sends HTML as text/plain under nosniff with no CSP (ISS-2358)

const SRC = join(import.meta.dirname, '..');
const html = { path: 'a/b.html', mime: 'text/html', name: 'b.html' };
const bytes = Buffer.from('<p>mail me: someone@example.com</p>');
const read = async () => bytes;

const app = new Hono()
  .get('/plain', (c) => sendStoredAttachment(c, html, read))
  .get('/ticket', (c) => sendStoredAttachment(c, html, read, { download: true }))
  .get('/private', (c) => {
    c.header('Cache-Control', 'private, no-store');
    return sendBytes(c, bytes);
  });

const directives = (v: string | null) => (v ?? '').split(',').map((d) => d.trim());

describe('a stored file answers with no-transform', () => {
  it.each(['/plain', '/ticket', '/private'])('%s carries no-transform', async (path) => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(directives(res.headers.get('cache-control'))).toContain('no-transform');
  });

  it.each(['/ticket', '/private'])('%s keeps private and no-store', async (path) => {
    const got = directives((await app.request(path)).headers.get('cache-control'));
    expect(got).toEqual(expect.arrayContaining(['private', 'no-store', 'no-transform']));
  });

  it('carries it on a ranged and an unsatisfiable answer too', async () => {
    for (const range of ['bytes=0-3', 'bytes=999-']) {
      const res = await app.request('/private', { headers: { Range: range } });
      expect(directives(res.headers.get('cache-control'))).toContain('no-transform');
    }
  });

  it('sends stored HTML under a type the edge does not rewrite, its bytes untouched', async () => {
    const res = await app.request('/plain');
    expect(res.headers.get('content-type')).toBe('text/plain');
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="b\.html"/);
  });

  it.each(['/plain', '/ticket'])(
    '%s sends stored HTML with no Content-Security-Policy, kept inert by nosniff',
    async (path) => {
      const res = await app.request(path);
      expect(res.headers.get('content-type')).toBe('text/plain');
      expect(res.headers.get('content-security-policy')).toBeNull();
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
    },
  );

  it('keeps nosniff on stored HTML a route typed by hand, and the sandbox on an SVG', async () => {
    const byHand = new Hono().get('/', (c) => {
      c.header('Content-Type', 'text/html');
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      return sendBytes(c, bytes);
    });
    const res = await byHand.request('/');
    expect(res.headers.get('content-security-policy')).toBeNull();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const svg = { path: 'a/b.svg', mime: 'image/svg+xml', name: 'b.svg' };
    const image = await new Hono().get('/', (c) => sendStoredAttachment(c, svg, read)).request('/');
    expect(image.headers.get('content-type')).toBe('image/svg+xml');
    expect(image.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(image.headers.get('content-disposition')).toMatch(/^attachment;/);
  });

  it('keeps a charset and leaves other types as they are', async () => {
    const typed = (type: string) =>
      new Hono().get('/', (c) => {
        c.header('Content-Type', type);
        return sendBytes(c, bytes);
      });
    const typeOf = async (type: string) =>
      (await typed(type).request('/')).headers.get('content-type');
    expect(await typeOf('text/html; charset=utf-8')).toBe('text/plain; charset=utf-8');
    expect(await typeOf('Application/XHTML+xml')).toBe('text/plain');
    expect(await typeOf('image/svg+xml')).toBe('image/svg+xml');
    expect(await typeOf('text/htmlx')).toBe('text/htmlx');
  });

  it('adds no-transform once, whatever the route set', () => {
    expect(storedFileCacheControl(null)).toBe('no-transform');
    expect(storedFileCacheControl('private, no-store')).toBe('private, no-store, no-transform');
    expect(storedFileCacheControl('private, No-Transform')).toBe('private, No-Transform');
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [p] : [];
  });
}

const REGISTRATION = /\b\w+\.(get|post|put|patch|delete)\(\s*'(\/[^']*)'/g;
const STORED_READ =
  /getStorage\(\)\.get\(|\.attachments\(\)\.get\(|readAttachmentBytes\(|mockupBytes\(|attachmentBytes\(/;
const STORED_ANSWER = /\bsendBytes\(|\bsendStoredAttachment\(/;

function storedFileRoutes(): { route: string; shared: boolean }[] {
  return sourceFiles(SRC).flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    const regs = [...text.matchAll(REGISTRATION)];
    return regs.flatMap((m, i) => {
      const handler = text.slice(m.index, regs[i + 1]?.index ?? text.length);
      if (!STORED_READ.test(handler)) return [];
      const route = `${relative(SRC, file)} ${m[1]?.toUpperCase()} ${m[2]}`;
      return [{ route, shared: STORED_ANSWER.test(handler) }];
    });
  });
}

describe('every stored-file route answers through sendBytes', () => {
  const found = storedFileRoutes();

  it('finds the stored-file routes this issue names', () => {
    expect(found.map((r) => r.route)).toEqual(
      expect.arrayContaining([
        'mockups/routes.ts GET /:id/mockups/:mk/content',
        'feedback/routes.ts GET /:id/feedback/:fb/attachments/:aid',
        'issues/attachment-routes.ts GET /:id/download',
        'comments/attachment-routes.ts GET /attachments/:id',
        'agent-sessions/attachment-routes.ts GET /:sessionId/attachments/:id/download',
        'uploads/routes.ts GET /download/:ticketId',
        'assistant/conversation-attachment-routes.ts GET /:id/attachments/:attachmentId/download',
      ]),
    );
  });

  it('names any stored-file route that answers around it, without no-transform', () => {
    expect(found.filter((r) => !r.shared).map((r) => r.route)).toEqual([]);
  });
});
