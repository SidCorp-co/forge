// @direct-test-of packages/core/src/feedback/service.ts
// @direct-test-of packages/core/src/feedback/submit-key.ts
// @direct-test-of packages/core/src/feedback/routes.ts
// A sender that lost its answer resends under its own submitKey (ISS-2096 c1-c3).

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

let projectId: string;
let otherProjectId: string;
let adminJwt: string;
let agentPat: string;

const item = (title: string, extra: Body = {}) => ({
  kind: 'bug',
  title,
  body: 'The total is off by one line.',
  screen: 'Checkout',
  ...extra,
});

const file = (token: string, project: string, body: Body) =>
  api(token, 'POST', `/api/projects/${project}/feedback`, body);

async function held(project: string): Promise<number> {
  const [row] = await rows<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM feedback WHERE project_id = ${project}`,
  );
  return Number(row?.n ?? 0);
}

const keyOf = (b: Body) => (b.feedback as Body).key as string;

beforeAll(async () => {
  const admin = await createTestUser({ verified: true });
  projectId = (await createTestProject(admin.id)).id;
  otherProjectId = (await createTestProject(admin.id)).id;
  await addProjectMember(projectId, admin.id, 'admin');
  await addProjectMember(otherProjectId, admin.id, 'admin');
  adminJwt = await userToken(admin.id);
  const agent = await createTestUser({ kind: 'agent' });
  await addProjectMember(projectId, agent.id, 'member');
  agentPat = await patToken(agent.id, [projectId]);
}, 180_000);

describe('a filing resent under its submitKey (ISS-2096)', () => {
  it('(c1) makes one item, and the second answer names it as a repeat', async () => {
    const before = await held(projectId);
    const first = await file(
      adminJwt,
      projectId,
      item('Cart total wrong', { submitKey: 'epod-1' }),
    );
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.repeat).toBeUndefined();
    const again = await file(
      adminJwt,
      projectId,
      item('Cart total wrong', { submitKey: 'epod-1' }),
    );
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.repeat).toBe(true);
    expect(keyOf(again.body)).toBe(keyOf(first.body));
    expect(await held(projectId)).toBe(before + 1);
  });

  it('(c2) other words under that key are refused naming the key and the item, and write nothing', async () => {
    const first = await file(adminJwt, projectId, item('Slip is blank', { submitKey: 'epod-2' }));
    expect(first.status).toBe(201);
    const before = await held(projectId);
    for (const changed of [{ title: 'Slip is cut off' }, { body: 'Only page two is blank.' }]) {
      const refused = await file(
        adminJwt,
        projectId,
        item('Slip is blank', { submitKey: 'epod-2', ...changed }),
      );
      expect(refused.status).toBe(422);
      const [why] = (refused.body.error as Body).refusals as { code: string; detail: string }[];
      expect(why?.code).toBe('FEEDBACK_SUBMIT_KEY_REUSED');
      expect(why?.detail).toContain('epod-2');
      expect(why?.detail).toContain(keyOf(first.body));
    }
    expect(await held(projectId)).toBe(before);
    const [row] = await rows<{ title: string }>(
      sql`SELECT title FROM feedback WHERE project_id = ${projectId} AND fb_seq = ${Number(keyOf(first.body).slice(3))}`,
    );
    expect(row?.title).toBe('Slip is blank');
  });

  it('(c3) a key is its sender’s own per project, and a send with none files each time', async () => {
    const first = await file(adminJwt, projectId, item('Label wraps', { submitKey: 'epod-3' }));
    const otherSender = await file(
      agentPat,
      projectId,
      item('Label wraps', { submitKey: 'epod-3' }),
    );
    expect(otherSender.status, JSON.stringify(otherSender.body)).toBe(201);
    expect(keyOf(otherSender.body)).not.toBe(keyOf(first.body));
    const otherTarget = await file(
      adminJwt,
      otherProjectId,
      item('Label wraps', { submitKey: 'epod-3' }),
    );
    expect(otherTarget.status, JSON.stringify(otherTarget.body)).toBe(201);
    const before = await held(projectId);
    await file(adminJwt, projectId, item('Label wraps'));
    await file(adminJwt, projectId, item('Label wraps'));
    expect(await held(projectId)).toBe(before + 2);
  });

  it('a product server key resends the same way', async () => {
    const minted = await api(adminJwt, 'POST', `/api/projects/${projectId}/feedback/server-keys`, {
      product: 'epod',
    });
    const secret = minted.body.secret as string;
    const first = await file(secret, projectId, item('Scan fails', { submitKey: 'epod-4' }));
    const again = await file(secret, projectId, item('Scan fails', { submitKey: 'epod-4' }));
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.feedback).toEqual({ key: keyOf(first.body), created: false });
  });
});
