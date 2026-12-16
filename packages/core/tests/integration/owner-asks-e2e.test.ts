/**
 * REQ-130 BC-4, BC-5: an owner's ask an agent takes becomes a record with who carries it and a due
 * time; one past its due with no word since reads slipped; the owner's evening message lists the day's
 * asks, or is one line where nothing slipped, and is told once a day.
 *
 * @direct-test-of packages/core/src/support/owner-ask-store.ts
 * @direct-test-of packages/core/src/support/owner-ask-routes.ts
 * @direct-test-of packages/core/src/support/owner-ask-summary.ts
 * @direct-test-of packages/core/src/owner-summary-sweep.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

let projectId = '';
let ownerId = '';
let token = '';
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const base = () => `/api/projects/${projectId}/support/owner-asks`;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const filed = {
  askedBy: 'roto',
  source: 'DM',
  what: 'Find why ISS-300 sat at needs_info after the ruling',
  carriedBy: 'forge master',
};

describe('the owner-ask record', () => {
  let id = '';

  it('is written with its carrier and due, and a due not in the future is refused by name', async () => {
    const past = await api(token, 'POST', base(), { ...filed, dueAt: inHours(-1) });
    expect(past.status, JSON.stringify(past.body)).toBe(400);
    expect(JSON.stringify(past.body)).toContain('SUPPORT_OWNER_ASK_DUE_PAST');

    const bare = await api(token, 'POST', base(), { askedBy: 'roto', what: 'a thing to do' });
    expect(bare.status).toBeGreaterThanOrEqual(400);

    const ok = await api(token, 'POST', base(), { ...filed, dueAt: inHours(10) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    id = ok.body.id as string;
    expect(ok.body).toMatchObject({ status: 'open', carriedBy: 'forge master', slipped: false });
  });

  it('reads slipped once past its due with no word since, and a word clears it', async () => {
    await db.execute(sql`UPDATE support_owner_asks
      SET due_at = now() - interval '2 hours', last_update_at = now() - interval '5 hours'
      WHERE id = ${id}`);
    const listed = await api(token, 'GET', base());
    expect((listed.body.asks as Doc[])[0]).toMatchObject({ id, slipped: true });

    const late = await api(token, 'PATCH', `${base()}/${id}`, { dueAt: inHours(-1) });
    expect(late.status).toBe(400);
    const said = await api(token, 'PATCH', `${base()}/${id}`, {
      note: 'cause found',
      dueAt: inHours(6),
      waitsOn: 'the owner',
    });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
    expect(said.body).toMatchObject({ slipped: false, waitsOn: 'the owner', note: 'cause found' });
  });

  it('tells the owner one evening message, listing the slipped day or one line, once a day', async () => {
    const { ownerAskSummaryOf } = await import('../../src/support/index.js');
    const { tellOwnerSummaries } = await import('../../src/owner-summary-sweep.js');
    const calm = await ownerAskSummaryOf(projectId, new Date());
    expect(calm).toMatchObject({ slipped: 0, body: null, asks: 1 });

    await db.execute(sql`UPDATE support_owner_asks
      SET due_at = now() - interval '1 hour', last_update_at = now() - interval '3 hours'
      WHERE id = ${id}`);
    const slipped = await ownerAskSummaryOf(projectId, new Date());
    expect(slipped?.slipped).toBe(1);
    expect(slipped?.body).toContain('past its due with no word since');
    expect(slipped?.body).toContain('waits on the owner');

    expect(await tellOwnerSummaries()).toBe(1);
    await tellOwnerSummaries();
    const told = (await db.execute(sql`
      SELECT count(*)::int AS n FROM notifications
       WHERE project_id = ${projectId} AND dedupe_key LIKE 'owner-asks-summary:%'`)) as unknown as {
      n: number;
    }[];
    expect(told[0]?.n).toBe(1);
  });

  it('refuses a word on a settled ask by name', async () => {
    const done = await api(token, 'PATCH', `${base()}/${id}`, { status: 'done', note: 'told him' });
    expect(done.status).toBe(200);
    const again = await api(token, 'PATCH', `${base()}/${id}`, { note: 'more' });
    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).toContain('SUPPORT_OWNER_ASK_SETTLED');
    const unknown = await api(
      token,
      'PATCH',
      `${base().replace(projectId, projectId)}/00000000-0000-4000-8000-000000000000`,
      { note: 'x' },
    );
    expect(JSON.stringify(unknown.body)).toContain('SUPPORT_OWNER_ASK_UNKNOWN');
  });
});
