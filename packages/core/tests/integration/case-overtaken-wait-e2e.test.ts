import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
  process.env.CORS_ORIGINS = 'https://web.forge.test';
});

import { sql } from 'drizzle-orm';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { surfaceOwnerWaits } from '../../src/support/owner-wait-surface.js';
import { projectWaits } from '../../src/support/wait-reminder-waits.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { HOUR, reminderWorld } from '../helpers/wait-reminder-world.js';

// ISS-1603 c7 (FB-1561 c1), ISS-2282 c44: the shape of sidcorp-mail's case 4ee55f5b: the wait on the
// owner begins at entry 7, his only answer is entry 3, and the issue behind it has closed.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new AgentWorld();
const rw = reminderWorld(w);
let caseId = '';
let master = '';

beforeAll(async () => {
  await rw.open();
  const member = await createTestUser({ verified: true });
  await addProjectMember(w.projectId, member.id, 'member');
  master = await userToken(member.id);
}, 120_000);

afterAll(() => w.stop());

const say = (body: Record<string, unknown>) =>
  api(body.as === 'owner' ? w.owner : master, 'POST', `/api/cases/${caseId}/messages`, body);
const note = (as: string, body: string) => say({ as, body });
const escalate = () =>
  say({
    as: 'master',
    body: 'Ship the mail fix or hold it?',
    waitOn: { role: 'owner' },
    options: [{ label: 'Ship it' }, { label: 'Hold it' }],
    recommendation: 'Ship it',
  });
const overtaken = (evidence?: string) =>
  say({
    as: 'master',
    body: 'The fix shipped under the closed issue, so there is nothing left to decide.',
    overtaken: evidence === undefined ? {} : { evidence },
  });

const listed = async () =>
  (await projectWaits(w.projectId, rw.state.slug, null, new Date())).map((x) => x.id);
const owed = async () =>
  ((await casesOwedPorts.ownerWaitsOwed?.(w.projectId)) ?? []).filter(
    (o) => o.wait === `case:${caseId}`,
  );
const posts = () => rows(sql`SELECT id FROM support_actions WHERE tool = 'master_post'`);

describe('ISS-1603 c7: a case wait the master records as overtaken leaves the pass brief', () => {
  it('stands in the brief while a resolve is refused and only a plain note was added', async () => {
    const opened = await api(w.owner, 'POST', `/api/projects/${w.projectId}/cases`, {
      title: 'Mail export fix',
      as: 'master',
      message: 'The mail export drops a column.',
      seats: [{ role: 'owner' }],
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    caseId = String(opened.body.id);
    expect((await escalate()).status).toBe(200);
    expect((await note('owner', 'Ship it')).status).toBe(200);
    for (const n of [4, 5, 6]) expect((await note('master', `note ${n}`)).status).toBe(200);
    const waiting = await escalate();
    expect(waiting.body.messages).toBe(7);
    expect(await surfaceOwnerWaits(new Date(Date.now() + HOUR))).toBeGreaterThanOrEqual(1);
    await rows(sql`UPDATE support_actions SET created_at = created_at - interval '25 hours'
      WHERE tool = 'owner_wait_surface'`);
    expect(await owed()).toHaveLength(1);

    const resolve = await say({ as: 'master', body: 'done', resolve: { outcome: 'shipped' } });
    expect(resolve.body.code).toBe('CASE_NOT_YOURS_TO_MOVE');
    const earlier = await say({
      as: 'master',
      body: 'done',
      resolve: { outcome: 'shipped' },
      answeredIn: 3,
    });
    expect(earlier.body.code).toBe('CASE_NOT_YOURS_TO_MOVE');
    expect((await note('master', 'overtaken: the issue closed')).status).toBe(200);
    expect(await owed(), 'a plain note took the wait off the brief').toHaveLength(1);
    expect(await listed()).toContain(`case:${caseId}`);
  });

  it('leaves both lists on the record, with no post and no answer of the owner’s', async () => {
    for (const bare of [await overtaken(), await overtaken('  ')]) {
      expect(bare.body.code, JSON.stringify(bare.body)).toBe('CASE_OVERTAKEN_EVIDENCE_REQUIRED');
    }
    const [surfaced] = await rows<{ id: string; thread: string }>(
      sql`SELECT id, thread FROM support_actions WHERE tool = 'owner_wait_surface'`,
    );
    const settle = await api(
      master,
      'POST',
      `/api/projects/${w.projectId}/support/master-settles`,
      {
        rid: rw.state.ops,
        thread: surfaced?.thread,
        messages: [surfaced?.id],
        answer: 'm-none',
        reason: 'shipped',
      },
    );
    expect(settle.body.code, 'a settle is no way off the brief').toBe(
      'SUPPORT_MASTER_SETTLE_NOT_OWED',
    );
    const r = await overtaken('release 1.34.0 shipped; ISS-41 closed');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ state: 'waiting', waitingOn: { role: 'owner' } });
    expect((r.body.log as unknown[]).at(-1)).toMatchObject({
      move: 'overtaken',
      by: { role: 'master' },
      evidence: 'release 1.34.0 shipped; ISS-41 closed',
    });
    expect(await owed()).toEqual([]);
    expect(await listed()).not.toContain(`case:${caseId}`);
    expect(await posts()).toEqual([]);
    const mine = await api(w.owner, 'GET', `/api/projects/${w.projectId}/needs-you/decisions`);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(JSON.stringify(mine.body)).toContain('release 1.34.0 shipped; ISS-41 closed');
  });

  it('keeps the owner Needs you readable when the overtaken note and evidence run long', async () => {
    const r = await say({
      as: 'master',
      body: `The fix shipped under the closed issue. ${'Nothing is left to decide here. '.repeat(8)}`,
      overtaken: {
        evidence: `release 1.34.0 shipped; ${'the owner chose (a) on 18/12. '.repeat(6)}`,
      },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const mine = await api(w.owner, 'GET', `/api/projects/${w.projectId}/needs-you/decisions`);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(JSON.stringify(mine.body)).toContain('Recorded as overtaken');
  });

  it('is no decision of his once overtaken, twice as on adminhub-fe case b0110793: listed only as overtaken, opening the case he takes it up on (ISS-2395 c10)', async () => {
    const mine = await api(w.owner, 'GET', `/api/projects/${w.projectId}/needs-you/decisions`);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    const read = mine.body as {
      decisions: { id: string }[];
      total: number;
      notDecisions: { reason: string; count: number; items: { key: string; opens: unknown }[] }[];
    };
    expect(read.decisions.map((d) => d.id)).not.toContain(`case:${caseId}`);
    expect(read.total).toBe(read.decisions.length);
    const overtakenRows = read.notDecisions.find((n) => n.reason === 'overtaken');
    expect(overtakenRows?.items).toEqual([
      expect.objectContaining({ key: caseId, opens: { kind: 'case', key: caseId } }),
    ]);
    const across = await api(w.owner, 'GET', '/api/me/attention');
    expect(across.status, JSON.stringify(across.body)).toBe(200);
    const section = (
      across.body as {
        needsYou: { decisions: { id: string }[]; waiting: number; owed: { reason: string }[] }[];
      }
    ).needsYou.flatMap((p) => p.decisions.map((d) => d.id));
    expect(section).not.toContain(`case:${caseId}`);
    expect(JSON.stringify(across.body)).not.toContain('"reason":"overtaken"');
  });

  it('is listed again once the owner takes it up', async () => {
    const forHim = await api(master, 'POST', `/api/cases/${caseId}/messages`, {
      as: 'owner',
      body: 'taken up for him',
      takeUp: true,
    });
    expect(forHim.body.code).toBe('CASE_ROLE_NOT_HELD');
    const r = await say({ as: 'owner', body: 'I still want to decide this.', takeUp: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ state: 'waiting', waitingOn: { role: 'owner' } });
    expect(await owed()).toHaveLength(1);
    expect(await listed()).toContain(`case:${caseId}`);
    const mine = await api(w.owner, 'GET', `/api/projects/${w.projectId}/needs-you/decisions`);
    expect((mine.body as { decisions: { id: string }[] }).decisions.map((d) => d.id)).toContain(
      `case:${caseId}`,
    );
    const across = await api(w.owner, 'GET', '/api/me/attention');
    expect(JSON.stringify(across.body), 'his Waiting-on-you lists it again').toContain(
      `case:${caseId}`,
    );
    const again = await say({ as: 'owner', body: 'again', takeUp: true });
    expect(again.body.code).toBe('CASE_NOTHING_TO_TAKE_UP');
  });

  it('a new wait on him inherits no earlier surfaced row', async () => {
    expect((await note('owner', 'Hold it')).status).toBe(200);
    expect((await escalate()).status).toBe(200);
    expect(await owed()).toEqual([]);
  });
});
