import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
  process.env.CORS_ORIGINS = 'https://web.forge.test';
});

import { sql } from 'drizzle-orm';
import { casesOwedMaster } from '../../src/cases/owed.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';

// ISS-2432 c12 (FB-1561): sidcorp-mail's case c184bfdc waited on the asker after its issues closed.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new AgentWorld();
let master = '';
let caseId = '';

beforeAll(async () => {
  await w.start();
  const member = await createTestUser({ verified: true });
  await addProjectMember(w.projectId, member.id, 'member');
  master = await userToken(member.id);
}, 120_000);

afterAll(() => w.stop());

const say = (body: Record<string, unknown>) =>
  api(master, 'POST', `/api/cases/${caseId}/messages`, { as: 'master', ...body });
const owed = async () => (await casesOwedMaster(w.projectId)).map((c) => c.id);

describe('ISS-2432 c12: the master closes a wait on the asker the record overtook', () => {
  it('stands in the brief, refuses a resolve, and a note leaves it listed', async () => {
    const opened = await api(master, 'POST', `/api/projects/${w.projectId}/cases`, {
      title: 'Mailbox quota for the sales team',
      as: 'master',
      message: 'Which mailboxes go over quota?',
      seats: [{ role: 'asker' }],
      waitOn: { role: 'asker' },
      followUpAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    caseId = String(opened.body.id);
    await rows(sql`UPDATE cases SET follow_up_at = now() - interval '1 hour' WHERE id = ${caseId}`);
    expect(await owed()).toContain(caseId);

    const resolve = await say({ body: 'ISS-40 closed', resolve: { outcome: 'shipped' } });
    expect(resolve.body.code).toBe('CASE_NOT_YOURS_TO_MOVE');
    expect(String(resolve.body.detail ?? JSON.stringify(resolve.body))).toContain('overtaken');
    expect((await say({ body: 'overtaken: ISS-40 and ISS-49 closed' })).status).toBe(200);
    expect(await owed(), 'a plain note took it off the brief').toContain(caseId);
  });

  it('ends the wait citing the records, clears the follow-up, and leaves the brief', async () => {
    const r = await say({
      body: 'The quota fix shipped under ISS-40 and ISS-49, both closed.',
      overtaken: { evidence: 'ISS-40, ISS-49 closed' },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ state: 'open', waitingOn: null, followUpAt: null });
    expect((r.body.log as unknown[]).at(-1)).toMatchObject({
      move: 'overtaken',
      by: { role: 'master' },
      evidence: 'ISS-40, ISS-49 closed',
    });
    expect(await owed()).not.toContain(caseId);
    const done = await say({ body: 'closed', resolve: { outcome: 'The quota fix shipped.' } });
    expect(done.body).toMatchObject({ state: 'resolved' });
  });
});
