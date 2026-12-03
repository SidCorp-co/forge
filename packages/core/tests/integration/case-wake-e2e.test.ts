/**
 * ISS-1536 phase 3 (REQ-110): a case waiting on a master wakes it, and a follow-up time wakes whoever
 * holds the case, once. The wake is an outbox event written in the act's own transaction; each is
 * planted here and read from the outbox, and the master's owed read names the case until it moves.
 *
 * @direct-test-of packages/core/src/cases/follow-up.ts
 * @direct-test-of packages/core/src/cases/owed.ts
 * @direct-test-of packages/core/src/cases/service.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { casesOwedMaster, wakeDueFollowUps } from '../../src/cases/index.js';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

let token = '';
let home = '';
let caseId = '';

const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
  const r = await api(token, method, path, body);
  return { status: r.status, body: r.body as Doc };
};
const wakes = async (why?: string) =>
  (
    await db.execute<{ payload: { caseId: string; why: string; seat: { role: string } } }>(
      sql`SELECT payload FROM pipeline_outbox WHERE type = 'case.seatWoken'`,
    )
  )
    .map((r) => r.payload)
    .filter((p) => p.caseId === caseId && (why === undefined || p.why === why));
const past = (when: string) =>
  db.execute(sql`UPDATE cases SET follow_up_at = ${when}::timestamptz WHERE id = ${caseId}::uuid`);

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const owner = await createTestUser({ verified: true });
  token = await userToken(owner.id);
  home = (await createTestProject(owner.id)).id;
}, 120_000);

afterAll(closeWorld);

describe('a case waiting on a master', () => {
  it('writes one wake naming the master seat, and the master owes the case', async () => {
    const r = await call('POST', `/api/projects/${home}/cases`, {
      title: 'Why the preview is blank',
      as: 'room_agent',
      message: 'Is the preview down?',
      seats: [{ role: 'master' }],
      waitOn: { role: 'master' },
    });
    expect(r.status).toBe(201);
    caseId = r.body.id as string;
    expect(await wakes('waiting')).toMatchObject([{ seat: { role: 'master' } }]);
    expect(await casesOwedMaster(home)).toMatchObject([
      { id: caseId, why: 'waiting', title: 'Why the preview is blank' },
    ]);
  });

  it("an other seat's say adds to the log and wakes nobody again", async () => {
    const r = await call('POST', `/api/cases/${caseId}/messages`, {
      as: 'room_agent',
      body: 'The person says it is urgent.',
    });
    expect(r.status).toBe(200);
    expect(await wakes('waiting')).toHaveLength(1);
  });

  it('is no longer owed once the master answers', async () => {
    const r = await call('POST', `/api/cases/${caseId}/messages`, {
      as: 'master',
      body: 'Restarted it.',
    });
    expect(r.status).toBe(200);
    expect(await casesOwedMaster(home)).toEqual([]);
  });
});

describe('a due follow-up time', () => {
  it('wakes its holder once, however often the timer runs', async () => {
    await call('POST', `/api/cases/${caseId}/messages`, {
      as: 'master',
      body: 'I will look again.',
      followUpAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(await wakeDueFollowUps()).toBe(0);
    await past('2020-01-01T00:00:00Z');
    expect(await wakeDueFollowUps()).toBe(1);
    expect(await wakeDueFollowUps()).toBe(0);
    expect(await wakes('follow_up')).toMatchObject([{ seat: { role: 'master' } }]);
    expect(await casesOwedMaster(home)).toMatchObject([{ id: caseId, why: 'follow_up' }]);
  });

  it('the holder acting without a new time settles it, and a new time can wake again', async () => {
    await call('POST', `/api/cases/${caseId}/messages`, { as: 'master', body: 'Still blank.' });
    expect(await casesOwedMaster(home)).toEqual([]);
    await call('POST', `/api/cases/${caseId}/messages`, {
      as: 'master',
      body: 'Later.',
      followUpAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await past('2020-01-02T00:00:00Z');
    expect(await wakeDueFollowUps()).toBe(1);
    expect(await wakes('follow_up')).toHaveLength(2);
  });

  it('wakes the seat a case waits on, and resolving leaves nothing due', async () => {
    await call('POST', `/api/cases/${caseId}/participants`, {
      as: 'master',
      seat: { role: 'owner' },
    });
    await call('POST', `/api/cases/${caseId}/messages`, {
      as: 'master',
      body: 'Which of the two?',
      waitOn: { role: 'owner' },
      options: [{ label: 'Restart' }, { label: 'Roll back' }],
      recommendation: 'Restart',
      followUpAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await past('2020-01-03T00:00:00Z');
    expect(await wakeDueFollowUps()).toBe(1);
    expect((await wakes('follow_up')).at(-1)).toMatchObject({ seat: { role: 'owner' } });
    await call('POST', `/api/cases/${caseId}/messages`, {
      as: 'owner',
      body: 'Restart.',
      resolve: { outcome: 'Restarted.' },
    });
    // resolving clears the time (the table refuses a resolved case that keeps one), so nothing is due
    expect(await wakeDueFollowUps()).toBe(0);
  });
});
