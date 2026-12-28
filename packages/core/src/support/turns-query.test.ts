// @direct-test-of packages/core/src/support/turns.ts
// ISS-2288 c117 (FB-1551): `support/turns` given a room or a thread names the thread read a master wants.
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';
import { turnsQuery } from './turns.js';

const THREAD_READ = 'GET /api/projects/:id/support/master-posts/threads/:thread?rid=<room>';

function turns() {
  const app = new Hono();
  app.get('/turns', turnsQuery, (c) => c.json({ ok: true }));
  app.onError((err, c) => {
    if (!(err instanceof HTTPException)) throw err;
    const cause = err.cause as { code: string; details: { path: string; detail: string }[] };
    return c.json({ message: err.message, code: cause.code, details: cause.details }, err.status);
  });
  return app;
}

type Refusal = { code: string; message: string; details: { path: string; detail: string }[] };

describe('support/turns refuses a room or a thread by naming the thread read (ISS-2288 c117)', () => {
  it.each(['rid=GENERAL', 'thread=t-1', 'rid=GENERAL&thread=t-1'])('?%s', async (query) => {
    const res = await turns().request(`/turns?${query}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as Refusal;
    expect(body.code).toBe('UNKNOWN_QUERY_PARAMETER');
    expect(body.message).toContain(THREAD_READ);
    for (const d of body.details) expect(d.detail).toContain(THREAD_READ);
  });

  it('refuses any other key as any unknown key, and answers with no query', async () => {
    const res = await turns().request('/turns?bogus=1');
    expect(res.status).toBe(400);
    expect(((await res.json()) as Refusal).message).not.toContain(THREAD_READ);
    expect((await turns().request('/turns')).status).toBe(200);
  });
});
