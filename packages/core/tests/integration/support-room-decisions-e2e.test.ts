import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { createTestFeedback, createTestIssue } from '../helpers/factories.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/room-decisions.ts
// @direct-test-of packages/core/src/support/room-decision-route.ts
//
// ISS-1885 (roto 2026-12-18): what a member decides in a room is recorded once with a key on the feedback,
// and the issue that feedback became reads it; a held key is never given another value unrecorded.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
const base = () => `/api/projects/${w.projectId}/support/room-decisions`;
const record = (body: unknown) => api(w.owner, 'POST', base(), body);
const read = (attachTo: string) => api(w.owner, 'GET', `${base()}?attachTo=${attachTo}`);

beforeAll(async () => {
  await w.start();
}, 120_000);
afterAll(() => w.stop());

describe('a decision a member gave in a room', () => {
  it('is recorded on the feedback, read from the issue it became, and refused by name when a held key is given another value', async () => {
    const issue = await createTestIssue(w.projectId, w.ownerId, 941, {
      status: 'open',
      createdAt: new Date(),
    });
    const fb = await createTestFeedback(w.projectId, w.ownerId, 940, [issue.id]);
    const made = await record({
      attachTo: fb,
      key: 'default-required',
      value: 'not required',
      by: 'tungdd',
      message: 'GENERAL/abc123',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = (made.body as { decision: { id: string } }).decision.id;

    const again = await record({
      attachTo: fb,
      key: 'default-required',
      value: 'not required',
      by: 'tungdd',
    });
    expect(again.status).toBe(200);
    expect((again.body as { already?: boolean }).already).toBe(true);

    const against = await record({
      attachTo: fb,
      key: 'default-required',
      value: 'required',
      by: 'judge',
    });
    expect(against.status).toBe(409);
    expect(refusalCodes(against.body)).toContain('SUPPORT_DECISION_KEY_HELD');
    expect(JSON.stringify(against.body)).toContain('not required');

    const seen = await read(issue.key);
    const listed = (seen.body as { decisions: { key: string; value: string; current: boolean }[] })
      .decisions;
    expect(listed.map((d) => [d.key, d.value, d.current])).toEqual([
      ['default-required', 'not required', true],
    ]);

    const bare = await record({
      attachTo: fb,
      key: 'default-required',
      value: 'required',
      by: 'tungdd',
      supersedes: id,
    });
    expect(refusalCodes(bare.body)).toContain('SUPPORT_DECISION_KEY_HELD');

    const changed = await record({
      attachTo: fb,
      key: 'default-required',
      value: 'required',
      by: 'tungdd',
      supersedes: id,
      changed: 'the new rule makes the field mandatory',
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(201);
    const after = (
      (await read(issue.key)).body as { decisions: { value: string; current: boolean }[] }
    ).decisions;
    expect(after.map((d) => [d.value, d.current])).toEqual([
      ['not required', false],
      ['required', true],
    ]);
  });

  it('refuses an item of no such name', async () => {
    const out = await record({ attachTo: 'FB-99999', key: 'k', value: 'v', by: 'x' });
    expect(out.status).toBe(404);
  });
});
