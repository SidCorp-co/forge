// @direct-test-of packages/core/src/middleware/zod-validator.ts
// @direct-test-of packages/core/src/servers/access-rules.ts
// @direct-test-of packages/core/src/servers/masking.ts
// BC-8 (ISS-1847 s21): no refusal body of a planted shape holds any part of the plant, and a row
// stored before the rules is served masked.
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zValidator } from '../middleware/zod-validator.js';
import { scopeFault } from './access-rules.js';
import { maskedObject } from './masking.js';

const PLANT = 'Secret123';
const KEYS = [
  `creds admin/${PLANT}`,
  `DATABASE_URL=postgres://app:${PLANT}@db/x`,
  `creds​ admin/${PLANT}`,
  `x${'y'.repeat(130)}${PLANT}`,
];

async function body(app: Hono, path: string, init?: RequestInit, refused = true): Promise<string> {
  const res = await app.request(path, init);
  if (refused) expect(res.status).toBe(400);
  return res.text();
}

describe('a refusal never echoes a key that is a credential', () => {
  it('the access door names a placeholder, and an ordinary key stays named', () => {
    for (const key of KEYS) {
      for (const kind of ['db_readonly', 'ssh_cert', 'root_session', 'app_token'] as const) {
        const out = scopeFault(kind, { [key]: 'x' });
        const text = JSON.stringify(out);
        expect(text, `${kind} ${key.slice(0, 12)}`).not.toContain(PLANT);
        expect(text).toContain('<key #0>');
      }
    }
    expect(JSON.stringify(scopeFault('db_readonly', { colour: 'x' }))).toContain('colour');
  });

  it('the request validator names a placeholder for an unknown key, a record key and a query key', async () => {
    const app = new Hono();
    app.post('/body', zValidator('json', z.strictObject({ a: z.string().optional() })), (c) =>
      c.json({}),
    );
    app.post(
      '/rec',
      zValidator('json', z.object({ params: z.record(z.string().max(60), z.string()) })),
      (c) => c.json({}),
    );
    app.get('/q', zValidator('query', z.object({ a: z.string().optional() })), (c) => c.json({}));
    // register the servers screen the way the route registry does
    await import('./order-shapes.js');
    for (const key of KEYS) {
      const post = (path: string, json: unknown) =>
        body(
          app,
          path,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(json),
          },
          path !== '/rec',
        );
      expect(await post('/body', { [key]: 1 }), key.slice(0, 12)).not.toContain(PLANT);
      expect(await post('/rec', { params: { [key]: 'v' } }), key.slice(0, 12)).not.toContain(PLANT);
      expect(await body(app, `/q?${encodeURIComponent(key)}=1`), key.slice(0, 12)).not.toContain(
        PLANT,
      );
    }
    // an ordinary unknown key is named exactly as before
    expect(await body(app, '/q?colour=1')).toContain('Unknown query parameter: `colour`');
    const own = await body(app, '/body', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ colour: 1 }),
    });
    expect(own).toContain('colour');
  });
});

describe('a stored row is served masked (read time)', () => {
  const token = `gh${'p_'}0123456789abcdefghijABCDEFGHIJ012345`;
  it('masks a key and a string that carry a credential structure, and leaves the rest', () => {
    const out = maskedObject({
      ok: 'hello',
      [`DATABASE_URL=postgres://app:${PLANT}@db/x`]: 'x',
      note: `yes ${token} done`,
      nested: { list: [`redis://:${PLANT}@cache:6379`] },
    });
    const text = JSON.stringify(out);
    expect(text).not.toContain(PLANT);
    expect(text).not.toContain('0123456789abcdef');
    expect(text).toContain('<key #1>');
    expect(text).toContain('[withheld:');
    expect((out as { ok: string }).ok).toBe('hello');
  });

  it('reads a key through the one normalisation the screens use (zero-width inside the structure)', () => {
    const out = maskedObject({ [`postgres:\u200b//app:${PLANT}@db/x`]: 'v', ok: 'hello' });
    expect(JSON.stringify(out)).not.toContain(PLANT);
    expect(JSON.stringify(out)).toContain('<key #0>');
  });
});
