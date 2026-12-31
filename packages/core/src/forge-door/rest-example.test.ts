// @direct-test-of packages/core/src/lib/door-catalog.ts
// @direct-test-of packages/core/src/prompt/facts/affordance-cards.ts
// ISS-2184, FB-1530, FB-1325: each served card example is judged by its own door's schema.
import { createFeedbackRequestSchema } from '@forge/contracts/feedback';
import { forgeFeedbackRequestSchema } from '@forge/contracts/forge-feedback';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { guideRoutes } from '../guides/routes.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { errorHandler } from '../middleware/error.js';
import type { RequestIdVars } from '../middleware/request-id.js';
import { forgeSubmitBody } from './routes.js';
import { forgeSubmitRequestOf } from './tool.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

async function examplesOf(door: string) {
  const res = await guideRoutes.request(`/guides/doors.md?door=${door}`);
  expect(res.status).toBe(200);
  const page = await res.text();
  const block = (label: string) => {
    const at = page.indexOf(label);
    if (at < 0) return null;
    const body = page.slice(at).match(/```json\n([\s\S]*?)\n```/)?.[1];
    return body ? (JSON.parse(body) as Record<string, unknown>) : null;
  };
  return { page, mcp: block('Example (MCP'), rest: block('Example over REST') };
}

describe('a feedback card shows each door its own example (ISS-2184)', () => {
  it('feedback.submit: the REST example is the body POST /api/forge/feedback takes', async () => {
    const { page, mcp, rest } = await examplesOf('feedback.submit');
    expect(page).toContain('Example over REST (`POST /api/forge/feedback`)');
    expect(rest).not.toBeNull();
    expect(forgeFeedbackRequestSchema.safeParse(rest).success).toBe(true);
    expect(rest).not.toHaveProperty('target');
    expect(mcp).toHaveProperty('target');
    expect(forgeSubmitRequestOf(mcp ?? {}).ok).toBe(true);
  });

  it('project_feedback.submit: the REST example names its one target under its own field', async () => {
    const { page, mcp, rest } = await examplesOf('project_feedback.submit');
    expect(page).toContain('Example over REST (`POST /api/projects/:id/feedback`)');
    expect(createFeedbackRequestSchema.safeParse(rest).success).toBe(true);
    expect(rest).toMatchObject({ requirement: 'REQ-12' });
    expect(mcp).toMatchObject({ target: { kind: 'requirement', ref: 'REQ-12' } });
    expect(page).toMatch(/over MCP as target \{ kind, ref \}, over REST as that one field/);
  });
});

describe('POST /api/forge/feedback refuses `target` naming whereSeen (ISS-2184 c3)', () => {
  const app = new Hono<{ Variables: RequestIdVars }>();
  app.onError(errorHandler);
  app.post('/', forgeSubmitBody, (c) => c.json({ ok: true }));
  const post = (body: unknown) =>
    app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('the MCP call sent to the route is refused at /target, naming whereSeen and the body', async () => {
    const res = await post({ kind: 'bug', title: 'x y z', target: { kind: 'tool', ref: 'a' } });
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as {
      error: { refusals: { path: string; detail: string }[] };
    };
    expect(error.refusals.map((r) => r.path)).toEqual(['/target']);
    expect(error.refusals[0]?.detail).toMatch(/takes where you met it as whereSeen/);
    expect(error.refusals[0]?.detail).toContain('{ kind: bug |');
  });

  it('another unknown key beside target is still named, and a good body passes', async () => {
    const res = await post({ kind: 'bug', title: 'x y z', target: {}, colour: 'red' });
    const { error } = (await res.json()) as { error: { refusals: { path: string }[] } };
    expect(error.refusals.map((r) => r.path)).toEqual(['/target', '/colour']);
    const ok = await post({ kind: 'bug', title: 'x y z', whereSeen: 'tool forge_describe' });
    expect(ok.status).toBe(200);
  });
});

// ISS-2397 c15 (FB-1856): the reporter read the first 200 characters, which held only the shape
describe('POST /api/forge/feedback answers a refused body with its faults first', () => {
  const app = new Hono<{ Variables: RequestIdVars }>();
  app.onError(errorHandler);
  app.post('/', forgeSubmitBody, (c) => c.json({ ok: true }));

  it('names kind and from in its opening sentence, and neither severity nor signalKey', async () => {
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'missing',
        title: 'no door between two projects',
        whereSeen: 'route POST /api/projects/:id/channel/handoffs',
        severity: 'high',
        signalKey: 'handoff-no-ecosystem',
        from: 'galewshot',
      }),
    });
    expect(res.status).toBe(400);
    const got = (await res.json()) as { detail: string };
    const opening = got.detail.split(/(?<=\.) /)[0] ?? '';
    expect(opening).toMatch(/^The body has 2 faults: at \/kind, .*bug.*; at \/from, .*object/);
    expect(opening).not.toMatch(/severity|signalKey/);
    expect(got.detail).toContain('{ kind: bug |');
  });
});
