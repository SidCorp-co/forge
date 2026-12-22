/**
 * ISS-2034 (REQ-141): an agent's click or type on a box is a write, held by the tier its box mode
 * is declared as; an undeclared box reads as production and refuses it by name.
 *
 * @direct-test-of packages/core/src/boxes/acts.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { closeWorld, type Doc, requester } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestUser } from '../helpers/factories.js';
import { type BoxWorld, boxFrames, boxWorld, healthy } from '../helpers/forge-box-world.js';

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

const declare = (declared: Record<string, string>) =>
  db.execute(sql`
    UPDATE project_policies
       SET document = jsonb_set(document, '{tiers}', ${JSON.stringify({ declared })}::jsonb)
     WHERE project_id = ${w.projectId}`);

const act = (id: string, command: string[]) =>
  requester(w.app as never, { bot })('bot', 'POST', `/api/boxes/${id}/acts`, { command });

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
    const click = await act(id, ['click', '@e1']);
    expect(click.status).toBe(403);
    expect(click.json).toMatchObject({ code: 'TIER_ACT_EXCEEDS' });
    expect(JSON.stringify(click.json)).toContain('box:browser');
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
