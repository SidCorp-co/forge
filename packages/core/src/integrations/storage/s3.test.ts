import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { S3Storage, s3SettingsFrom } from './s3.js';

const settings = s3SettingsFrom({
  S3_ENDPOINT: 'http://127.0.0.1:9',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'shared',
  S3_PREFIX: 'forge-dev',
  S3_FORCE_PATH_STYLE: 'true',
  S3_ACCESS_KEY_ID: 'unit',
  S3_SECRET_ACCESS_KEY: 'unit',
});
const storage = new S3Storage(settings, '/app/uploads');

describe('S3Storage keeps every key under S3_PREFIX (ISS-1364)', () => {
  it('reads a prefix with or without its trailing slash as one folder', () => {
    expect(settings.prefix).toBe('forge-dev/');
    expect(storage.objectKey('issues/1/a.png')).toBe('forge-dev/issues/1/a.png');
  });

  it('resolves its own s3:// path and a local-driver row under UPLOADS_DIR to the same key', () => {
    expect(storage.locate('s3://shared/forge-dev/issues/1/a.png')).toBe('forge-dev/issues/1/a.png');
    expect(storage.locate('/app/uploads/issues/1/a.png')).toBe('forge-dev/issues/1/a.png');
  });

  it('refuses a key or a path that would land outside the prefix, by name', () => {
    expect(() => storage.objectKey('../agenfold-dev/x')).toThrow(
      /storage key "..\/agenfold-dev\/x"/,
    );
    expect(() => storage.objectKey('/abs')).toThrow(/not a relative path/);
    expect(() => storage.locate('s3://shared/agenfold-dev/x')).toThrow(
      /outside s3:\/\/shared\/forge-dev\//,
    );
    expect(() => storage.locate('s3://other/forge-dev/x')).toThrow(/outside s3:\/\/shared/);
    expect(() => storage.locate('/srv/elsewhere/x')).toThrow(/neither an s3:\/\/ path nor a file/);
    expect(() => storage.locate('relative/x')).toThrow(/neither an s3:\/\/ path nor a file/);
  });

  it('refuses settings with one unset, naming it', () => {
    expect(() =>
      s3SettingsFrom({
        S3_ENDPOINT: 'http://127.0.0.1:9',
        S3_REGION: 'us-east-1',
        S3_BUCKET: undefined,
        S3_PREFIX: 'p',
        S3_FORCE_PATH_STYLE: 'false',
        S3_ACCESS_KEY_ID: 'a',
        S3_SECRET_ACCESS_KEY: 'b',
      }),
    ).toThrow(
      /the s3 storage driver cannot start:\n {2}- S3_BUCKET: required when STORAGE_DRIVER=s3; it is unset/,
    );
  });
});

/**
 * A store behind an edge that rewrites HTML as Cloudflare does (ISS-2358): it keeps each object with
 * the type it was put with, honours S3's response-content-type and response-cache-control overrides
 * as MinIO does, and on the way out obfuscates each email address and adds a script to any answer
 * typed text/html that does not say no-transform.
 */
function rewritingEdge(): Server {
  const objects = new Map<string, { body: Buffer; type: string }>();
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://edge');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'PUT') {
        const type = req.headers['content-type'] ?? 'application/octet-stream';
        objects.set(url.pathname, { body: Buffer.concat(chunks), type });
        res.writeHead(200, { etag: '"e"' }).end();
        return;
      }
      const stored = objects.get(url.pathname);
      if (stored === undefined) {
        res.writeHead(404, { 'content-type': 'application/xml' });
        res.end('<Error><Code>NoSuchKey</Code></Error>');
        return;
      }
      const type = url.searchParams.get('response-content-type') ?? stored.type;
      const cache = url.searchParams.get('response-cache-control') ?? '';
      let body = stored.body;
      if (type.startsWith('text/html') && !cache.includes('no-transform')) {
        body = Buffer.from(
          `${body
            .toString('utf8')
            .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email&#160;protected]')}<script src="/cdn-cgi/scripts/email-decode.min.js"></script>`,
        );
      }
      const headers: Record<string, string> = {
        'content-type': type,
        'content-length': String(body.length),
      };
      if (cache !== '') headers['cache-control'] = cache;
      res.writeHead(200, headers).end(body);
    });
  });
}

describe('S3Storage reads a stored page back byte for byte through a rewriting edge (ISS-2358)', () => {
  const edge = rewritingEdge();
  let store: S3Storage;
  beforeAll(async () => {
    await new Promise<void>((done) => edge.listen(0, '127.0.0.1', done));
    const { port } = edge.address() as AddressInfo;
    store = new S3Storage(
      s3SettingsFrom({
        S3_ENDPOINT: `http://127.0.0.1:${port}`,
        S3_REGION: 'us-east-1',
        S3_BUCKET: 'shared',
        S3_PREFIX: 'forge-dev',
        S3_FORCE_PATH_STYLE: 'true',
        S3_ACCESS_KEY_ID: 'unit',
        S3_SECRET_ACCESS_KEY: 'unit',
      }),
      '/app/uploads',
    );
  });
  afterAll(() => new Promise<void>((done) => edge.close(() => done())));

  it('gets an HTML file stored as text/html unchanged, its email addresses and no added script', async () => {
    const page = Buffer.from(
      '<!doctype html><p>Write to ana.nguyen@example.com</p><input value="b@example.org">',
    );
    const { path } = await store.put('mockups/mk15/index.html', page, 'text/html');
    const back = await store.get(path);
    expect(back.toString('utf8')).toBe(page.toString('utf8'));
    expect(back.equals(page)).toBe(true);
  });

  it('asks the store for opaque bytes no hop may transform, on every read', () => {
    expect(store.readInput('s3://shared/forge-dev/a.html')).toEqual({
      Bucket: 'shared',
      Key: 'forge-dev/a.html',
      ResponseContentType: 'application/octet-stream',
      ResponseCacheControl: 'no-store, no-transform',
    });
  });

  it('still answers a key the store does not hold as a missing file', async () => {
    await expect(store.get('s3://shared/forge-dev/none.html')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
