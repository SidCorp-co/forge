/**
 * A client app's own server files its users' feedback into its Forge project with an intake key that
 * can do nothing else (ISS-1975, REQ-134): a feedback server key of scope `report`, minted by a holder
 * of `project.admin`. It files `POST /api/projects/:id/feedback/report` as its own account (a member of
 * nothing), the item naming the key's name as its channel, answers the item's key, created and status,
 * takes a screenshot of at most 5MB decoded, and is refused by name everywhere else, after revoke and
 * by a filing key's routes. Through the app, against real Postgres.
 *
 * @direct-test-of packages/core/src/feedback/server-key-door.ts
 * @direct-test-of packages/core/src/feedback/server-keys.ts
 * @direct-test-of packages/core/src/feedback/report.ts
 * @direct-test-of packages/core/src/middleware/bearer.ts
 * @direct-test-of packages/contracts/src/feedback-server-keys.ts
 * @direct-test-of packages/core/src/db/schema-feedback-server-keys.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const codeOf = (b: Body): string | undefined => {
  const error = b.error as Body | undefined;
  const refusals = error?.refusals as { code: string }[] | undefined;
  return refusals?.[0]?.code ?? (error?.code as string | undefined) ?? (b.code as string);
};

const item = (title: string) => ({ kind: 'bug', title, screen: 'Checkout' });

async function filedOn(projectId: string): Promise<number> {
  const [row] = await rows<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM feedback WHERE project_id = ${projectId}`,
  );
  return Number(row?.n ?? 0);
}

let projectId: string;
let otherProjectId: string;
let adminJwt: string;
let memberJwt: string;

const keys = () => `/api/projects/${projectId}/feedback/server-keys`;
const mint = (token: string, body: Body) => api(token, 'POST', keys(), body);

beforeAll(async () => {
  const admin = await createTestUser({ verified: true });
  projectId = (await createTestProject(admin.id)).id;
  await addProjectMember(projectId, admin.id, 'admin');
  adminJwt = await userToken(admin.id);
  otherProjectId = (await createTestProject(admin.id)).id;
  await addProjectMember(otherProjectId, admin.id, 'admin');
  const member = await createTestUser({ verified: true });
  await addProjectMember(projectId, member.id, 'member');
  memberJwt = await userToken(member.id);
}, 180_000);

describe('an intake key, a client app server reporting its users feedback (ISS-1975, REQ-134)', () => {
  const report = (said: string, extra: Body = {}) => ({
    said,
    whereSeen: 'https://anhome.example/ask',
    kind: 'bug',
    ...extra,
  });
  const reportUrl = (id: string) => `/api/projects/${id}/feedback/report`;
  const mintIntake = async (product = 'hphome-backend') => {
    const out = await mint(adminJwt, { product, scope: 'report' });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    return { secret: out.body.secret as string, key: out.body.key as Body };
  };

  it('(a) is minted by an admin, shown once, listed with its scope and last use, and its account is a member of nothing', async () => {
    const { secret, key } = await mintIntake();
    expect(secret).toMatch(/^fsk_/);
    expect(key).toMatchObject({ product: 'hphome-backend', scope: 'report', lastUsedAt: null });
    const [account] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM project_members pm
          JOIN feedback_server_keys k ON k.account_id = pm.user_id WHERE k.id = ${key.id as string}`,
    );
    expect(Number(account?.n)).toBe(0);
    const listed = await api(adminJwt, 'GET', keys());
    expect(JSON.stringify(listed.body)).not.toContain(secret);
    const byMember = await api(memberJwt, 'POST', keys(), { product: 'x', scope: 'report' });
    expect(byMember.status).toBe(403);
    const bad = await api(adminJwt, 'POST', keys(), { product: 'x', scope: 'admin' });
    expect(bad.status).toBe(400);
  });

  it('(b) files a report as its own account, the key name the channel, and answers key, created and status', async () => {
    const { secret, key } = await mintIntake();
    const shot = Buffer.alloc(5 * 1024 * 1024, 7).toString('base64');
    const filed = await api(
      secret,
      'POST',
      reportUrl(projectId),
      report('Hỏi AI answered with the wrong house', {
        screenshot: { name: 'shot.png', mime: 'image/png', contentBase64: shot, redacted: true },
      }),
    );
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    const fbKey = (filed.body.feedback as Body).key as string;
    expect(fbKey).toMatch(/^FB-\d+$/);
    expect(filed.body).toMatchObject({
      created: true,
      status: 'new',
      screenshot: 'kept',
      reporter: { kind: 'product', product: 'hphome-backend' },
    });
    expect((filed.body.feedback as Body).status).toBe('new');
    // only those fields: nothing of the item beyond its own filing's answer
    expect(Object.keys(filed.body).sort()).toEqual(
      ['created', 'feedback', 'reporter', 'screenshot', 'status'].sort(),
    );

    const read = await api(adminJwt, 'GET', `/api/projects/${projectId}/feedback/${fbKey}`);
    const view = read.body.feedback as Body;
    expect((view.reporters as Body[])[0]).toMatchObject({
      agency: 'agent',
      product: 'hphome-backend',
      name: 'hphome-backend',
    });
    expect((view.target as Body).type).toBe('screen');
    const listed = await api(adminJwt, 'GET', keys());
    const row = (listed.body.keys as Body[]).find((k) => k.id === key.id);
    expect(row?.lastUsedAt).not.toBeNull();

    const tooBig = Buffer.alloc(5 * 1024 * 1024 + 1, 7).toString('base64');
    const before = await filedOn(projectId);
    const over = await api(
      secret,
      'POST',
      reportUrl(projectId),
      report('Too large a picture', {
        screenshot: { name: 'big.png', mime: 'image/png', contentBase64: tooBig, redacted: true },
      }),
    );
    expect(over.status).toBe(422);
    expect(await filedOn(projectId)).toBe(before);
  });

  it('(c) is refused by name on every other route, on another project, and for what a filing key does', async () => {
    const { secret } = await mintIntake();
    const filing = (await mint(adminJwt, { product: 'epod' })).body.secret as string;
    const here = await filedOn(projectId);
    const there = await filedOn(otherProjectId);
    const own = await api(secret, 'POST', reportUrl(projectId), report('Own filing'));
    const ownKey = (own.body.feedback as Body).key as string;

    const refused: [string, 'GET' | 'POST', string, Body?][] = [
      ['another project', 'POST', reportUrl(otherProjectId), report('x')],
      ['the filing route', 'POST', `/api/projects/${projectId}/feedback`, item('x')],
      ['a read of its own filing', 'GET', `/api/projects/${projectId}/feedback/${ownKey}`],
      ['the list', 'GET', `/api/projects/${projectId}/feedback`],
      ['issues', 'GET', `/api/projects/${projectId}/issues`],
      ['minting', 'POST', keys(), { product: 'y', scope: 'report' }],
      ['whoami', 'GET', '/api/auth/me'],
      ['report GET', 'GET', reportUrl(projectId)],
    ];
    for (const [what, method, path, body] of refused) {
      const out = await api(secret, method, path, body);
      expect(out.status, what).toBe(403);
      expect(codeOf(out.body), what).toBe('FEEDBACK_SERVER_KEY_SCOPE');
      expect(JSON.stringify(out.body), what).not.toContain('Own filing');
    }
    // and a filing key does not file a report
    const byFiling = await api(filing, 'POST', reportUrl(projectId), report('x'));
    expect(byFiling.status).toBe(403);
    expect(codeOf(byFiling.body)).toBe('FEEDBACK_SERVER_KEY_SCOPE');
    expect(await filedOn(projectId)).toBe(here + 1);
    expect(await filedOn(otherProjectId)).toBe(there);
  });

  it('(d) a filing key of the same name does not read what the intake key filed', async () => {
    const { secret } = await mintIntake('shared-name');
    const filing = (await mint(adminJwt, { product: 'shared-name' })).body.secret as string;
    const own = await api(secret, 'POST', reportUrl(projectId), report('Shared name report'));
    const fbKey = (own.body.feedback as Body).key as string;
    const read = await api(filing, 'GET', `/api/projects/${projectId}/feedback/${fbKey}`);
    expect(read.status).toBe(403);
    expect(codeOf(read.body)).toBe('FEEDBACK_SERVER_KEY_NOT_ITS_FILING');
  });

  it('(e) a revoked key is refused on its next call and files nothing', async () => {
    const { secret, key } = await mintIntake();
    expect((await api(secret, 'POST', reportUrl(projectId), report('before revoke'))).status).toBe(
      201,
    );
    await api(adminJwt, 'DELETE', `${keys()}/${key.id as string}`);
    const before = await filedOn(projectId);
    const out = await api(secret, 'POST', reportUrl(projectId), report('after revoke'));
    expect(out.status).toBe(401);
    expect(codeOf(out.body)).toBe('FEEDBACK_SERVER_KEY_REVOKED');
    expect(await filedOn(projectId)).toBe(before);
  });
});
