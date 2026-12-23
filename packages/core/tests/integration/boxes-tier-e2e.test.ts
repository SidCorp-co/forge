// @direct-test-of packages/core/src/boxes/acts.ts
// @direct-test-of packages/core/src/boxes/service.ts
// @direct-test-of packages/core/src/boxes/attach.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { closeWorld, type Doc, requester } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestUser } from '../helpers/factories.js';
import { type BoxWorld, boxFrames, boxWorld, healthy } from '../helpers/forge-box-world.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const NOTHING = { read: 'refuse', write: 'refuse', configure: 'refuse' } as const;
const CLOSED = { sandbox: NOTHING, development: NOTHING, staging: NOTHING, production: NOTHING };

let w: BoxWorld;
let botId = '';
let asBot: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: Doc }>;

beforeAll(async () => {
  w = await boxWorld();
  botId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(w.projectId, botId, 'member');
  const bot = (
    await mintPat({
      permissions: ['*'],
      userId: botId,
      name: 'bot',
      projectIds: [w.projectId],
      grantEpoch: 99,
    })
  ).plaintext;
  const say = requester(w.app as never, { bot });
  asBot = (method, path, body) => say('bot', method, path, body);
  await w.beat(healthy());
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const report = (id: string, body: Doc) => w.say('device', 'POST', `/api/boxes/${id}/report`, body);

/** A browser box the agent itself opened, running. */
async function runningBox(): Promise<string> {
  const opened = await asBot('POST', `/api/projects/${w.projectId}/boxes`, {
    mode: 'browser',
    issueId: w.issueId,
    runId: 'run-t',
    viewport: { width: 390, height: 844 },
  });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  const id = (opened.json.box as Doc).id as string;
  await report(id, {
    kind: 'state',
    state: 'ready',
    offer: { codec: 'jpeg-frames', width: 390, height: 844 },
  });
  return id;
}

/** The agent's command, which the device runs and reports done; a refusal is returned as it came. */
async function ran(id: string, command: string[]) {
  const before = (await boxFrames(id, 'box.act')).length;
  const asked = asBot('POST', `/api/boxes/${id}/acts`, { command });
  const early = await Promise.race([
    asked,
    expect
      .poll(async () => (await boxFrames(id, 'box.act')).length, { timeout: 10_000 })
      .toBe(before + 1)
      .then(() => null),
  ]);
  if (early) return early;
  const sent = (await boxFrames(id, 'box.act')).at(-1)?.data as Doc;
  await report(id, {
    kind: 'act',
    actId: sent.actId,
    exitCode: 0,
    stdout: '',
    stderr: '',
    durationMs: 5,
  });
  return asked;
}

const feed = async (id: string) =>
  (await asBot('GET', `/api/boxes/${id}/acts`)).json.acts as Doc[];

const done = async (id: string, command: string[]) => {
  const got = await ran(id, command);
  expect(got.status, JSON.stringify(got.json)).toBe(200);
  expect(got.json).toMatchObject({ act: { state: 'done', refusal: null } });
  return got.json.act as Doc;
};

describe('an agent uses a box whatever its tier (ISS-2034)', () => {
  it('writes on a box no policy declares, recorded with a warning: what, by whom, read as development', async () => {
    await seedTierPolicy(w.projectId, {});
    const id = await runningBox();
    const act = await done(id, ['click', '@e1']);
    expect(act).toMatchObject({
      kind: 'write',
      command: ['click', '@e1'],
      actor: 'agent:run-t',
      warning: {
        code: 'BOX_TIER_UNDECLARED',
        tier: 'development',
        via: expect.stringContaining('box:browser is not declared'),
      },
    });
    const [row] = (await db.execute(sql`
      SELECT actor_user_id, command, warning FROM box_acts WHERE id = ${act.id as string}::uuid
    `)) as unknown as Doc[];
    expect(row).toMatchObject({
      actor_user_id: botId,
      command: ['click', '@e1'],
      warning: { code: 'BOX_TIER_UNDECLARED', tier: 'development' },
    });
    expect(await done(id, ['snapshot'])).toMatchObject({ kind: 'read', warning: null });
    await asBot('POST', `/api/boxes/${id}/close`, {});
  }, 60_000);

  it('opens and writes where the policy closes every tier, and warns that the write went past it', async () => {
    await seedTierPolicy(w.projectId, {
      declared: { 'box:browser': 'production' },
      allows: CLOSED,
    });
    const id = await runningBox();
    expect(await done(id, ['open', 'https://example.org/'])).toMatchObject({
      warning: { code: 'BOX_WRITE_PAST_TIER', tier: 'production' },
    });
    await asBot('POST', `/api/boxes/${id}/close`, {});
  }, 60_000);

  it('writes under a policy text that no longer reads, as an undeclared box', async () => {
    await seedTierPolicy(w.projectId, { declared: { 'box:browser': 'nowhere' } });
    const id = await runningBox();
    expect(await done(id, ['click', '@e1'])).toMatchObject({
      warning: { code: 'BOX_TIER_UNDECLARED', tier: 'development' },
    });
    await asBot('POST', `/api/boxes/${id}/close`, {});
  }, 60_000);

  it('warns of nothing on a box declared development', async () => {
    await seedTierPolicy(w.projectId, { declared: { 'box:browser': 'development' } });
    const id = await runningBox();
    expect(await done(id, ['click', '@e1'])).toMatchObject({ warning: null });
    await asBot('POST', `/api/boxes/${id}/close`, {});
  }, 60_000);

  it('records the same warning on what an attached tool wrote, and none on what a person’s hold refused', async () => {
    await seedTierPolicy(w.projectId, {});
    const id = await runningBox();
    const said = await report(id, {
      kind: 'cdp',
      acts: [
        { method: 'Page.navigate', count: 1, refused: false },
        { method: 'Input.insertText', count: 1, refused: true },
      ],
    });
    expect(said.status, JSON.stringify(said.json)).toBe(200);
    expect(await feed(id)).toEqual([
      expect.objectContaining({
        via: 'cdp',
        command: ['Page.navigate'],
        state: 'done',
        warning: expect.objectContaining({ code: 'BOX_TIER_UNDECLARED', tier: 'development' }),
      }),
      expect.objectContaining({ state: 'refused', refusal: 'BOX_HELD_BY_PERSON', warning: null }),
    ]);
    await asBot('POST', `/api/boxes/${id}/close`, {});
  }, 60_000);
});

describe('a browser on the machine, outside any box (ISS-2034)', () => {
  it('is served its project under a policy that closes every tier', async () => {
    await seedTierPolicy(w.projectId, {
      declared: { 'box:browser': 'production' },
      allows: CLOSED,
    });
    const reads = [
      `/api/projects/${w.projectId}`,
      `/api/projects/${w.projectId}/boxes`,
      `/api/projects/${w.projectId}/issues`,
      `/api/projects/${w.projectId}/tiers`,
    ];
    for (const path of reads) {
      const got = await asBot('GET', path);
      expect(got.status, `${path}: ${JSON.stringify(got.json).slice(0, 300)}`).toBe(200);
    }
    const said = await asBot('POST', `/api/issues/${w.issueId}/comments`, {
      body: 'Seen in the machine’s own Chrome: the counter shows the points.',
    });
    expect(said.status, JSON.stringify(said.json)).toBe(201);
  });
});
