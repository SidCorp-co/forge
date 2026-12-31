// ISS-2402 c10 (FB-1563): an exec order sends its stdout straight to a project secret. The history
// keeps exit code, byte length and sha8; a target the caller cannot write is refused with nothing run.
// @direct-test-of packages/core/src/servers/stdout-secret.ts
// @direct-test-of packages/core/src/servers/commands.ts

import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { api, type Body, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const PRINTED = `planted-stdout-${randomUUID()}`;
const SHA8 = createHash('sha256').update(PRINTED).digest('hex').slice(0, 8);
const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const box = `dev-docker-${tag}`;
let projectId: string;
let foreignId: string;
let owner: string;
let member: string;

const base = () => `/api/projects/${projectId}/servers/commands`;
const order = (token: string, stdoutSecret: Record<string, unknown>) =>
  api(token, 'POST', base(), {
    server: box,
    service: box,
    action: 'exec',
    params: { target: 'app', command: ['cat', '/run/app/key'] },
    stdoutSecret,
  });
const count = async () =>
  (await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM server_commands WHERE action = 'exec'`))[0]
    ?.n;

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  const stranger = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  foreignId = (await createTestProject(stranger.id)).id;
  await addProjectMember(projectId, ownerUser.id, 'admin');
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  const made = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: box,
    approverIds: [ownerUser.id],
    role: 'monitoring',
    kind: 'docker',
    environment: 'dev',
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
}, 120_000);

describe('an exec order whose stdout is a secret', () => {
  it('stores what the machine printed and keeps only its exit code, length and sha8', async () => {
    const ordered = await order(owner, { scope: 'app', name: 'signing-key' });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
    const command = ordered.body.command as Body & { id: string };
    expect(command.state).toBe('approved');
    const claim = await api(member, 'POST', `${base()}/${command.id}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(claim.body.command).toMatchObject({
      params: { stdoutTo: { project: projectId, scope: 'app', name: 'signing-key' } },
    });
    const report = await api(member, 'POST', `${base()}/${command.id}/report`, {
      signature: claim.body.signature,
      ok: true,
      exitCode: 0,
      stdout: PRINTED,
      after: { said: PRINTED },
      result: `printed ${PRINTED}`,
    });
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(report.body.command).toMatchObject({
      state: 'succeeded',
      exitCode: 0,
      result: `${PRINTED.length} bytes, sha8 ${SHA8}; stored to secret://app/signing-key`,
    });
    const history = await api(owner, 'GET', `${base()}?server=${box}`);
    expect(JSON.stringify(history.body)).not.toContain(PRINTED);
    const [row] = await rows<{ t: string }>(
      sql`SELECT row_to_json(c)::text AS t FROM server_commands c WHERE c.id = ${command.id}`,
    );
    expect(row?.t).not.toContain(PRINTED);
    const stored = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM project_secrets WHERE project_id = ${projectId} AND scope = 'app' AND name = 'signing-key'`,
    );
    expect(stored[0]?.n).toBe(1);
  });

  it('refuses a target in a project the caller cannot write, with nothing run', async () => {
    const before = await count();
    for (const res of [
      await order(owner, { project: foreignId, scope: 'app', name: 'signing-key' }),
      await order(member, { scope: 'app', name: 'another-key' }),
    ]) {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(JSON.stringify(res.body)).toContain('SERVER_STDOUT_SECRET_REFUSED');
    }
    expect(await count()).toBe(before);
  });
});
