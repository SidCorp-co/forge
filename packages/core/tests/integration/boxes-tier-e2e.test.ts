// @direct-test-of packages/core/src/boxes/acts.ts

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { closeWorld, type Doc, requester } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestUser } from '../helpers/factories.js';
import { type BoxWorld, boxFrames, boxWorld, healthy } from '../helpers/forge-box-world.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

let w: BoxWorld;
let bot = '';

beforeAll(async () => {
  w = await boxWorld();
  const botId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(w.projectId, botId, 'member');
  bot = (
    await mintPat({
      permissions: ['*'],
      userId: botId,
      name: 'bot',
      projectIds: [w.projectId],
      grantEpoch: 99,
    })
  ).plaintext;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const declare = (declared: Record<string, string>) => seedTierPolicy(w.projectId, { declared });

const act = (id: string, command: string[]) =>
  requester(w.app as never, { bot })('bot', 'POST', `/api/boxes/${id}/acts`, { command });

// null where the act went to the box instead of being held
const heldAnswer = (id: string, command: string[]) =>
  Promise.race([act(id, command), new Promise<null>((r) => setTimeout(() => r(null), 5_000))]);

describe('an agent acts on a box by its tier', () => {
  it('refuses a click on an undeclared box by name, and lets a declared development box click', async () => {
    await w.beat(healthy());
    const opened = await w.say('agent', 'POST', `/api/projects/${w.projectId}/boxes`, {
      mode: 'browser',
      issueId: w.issueId,
      runId: 'run-t',
      viewport: { width: 390, height: 844 },
    });
    expect(opened.status, JSON.stringify(opened.json)).toBe(201);
    const id = (opened.json.box as Doc).id as string;
    await w.say('device', 'POST', `/api/boxes/${id}/report`, {
      kind: 'state',
      state: 'ready',
      offer: { codec: 'jpeg-frames', width: 390, height: 844 },
    });
    await declare({});
    const before = (await boxFrames(id, 'box.act')).length;
    const open = await heldAnswer(id, ['open', 'https://example.org/']);
    expect(open?.status, 'an agent opening a page on an undeclared box').toBe(403);
    const click = await heldAnswer(id, ['click', '@e1']);
    expect(click?.status).toBe(403);
    expect(click?.json).toMatchObject({ code: 'TIER_ACT_EXCEEDS' });
    expect(JSON.stringify(click?.json)).toContain('box:browser');
    expect((await boxFrames(id, 'box.act')).length).toBe(before);

    await declare({ 'box:browser': 'development' });
    const ok = act(id, ['click', '@e1']);
    await expect
      .poll(async () => (await boxFrames(id, 'box.act')).length, { timeout: 10_000 })
      .toBe(before + 1);
    const sent = (await boxFrames(id, 'box.act')).at(-1)?.data as Doc;
    expect(sent).toMatchObject({ kind: 'write', command: ['click', '@e1'] });
    await w.say('device', 'POST', `/api/boxes/${id}/report`, {
      kind: 'act',
      actId: sent.actId,
      exitCode: 0,
      stdout: '',
      stderr: '',
      durationMs: 5,
    });
    expect((await ok).json).toMatchObject({ act: { state: 'done' } });
    await w.say('agent', 'POST', `/api/boxes/${id}/close`, {});
  }, 60_000);
});
