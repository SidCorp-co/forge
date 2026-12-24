/**
 * A project's secrets and variables are one kind of value (ISS-2143, REQ-146), against real Postgres.
 * A secret stored through the old path (`PUT /secrets/<scope>/<name>`) is a sensitive value of the one
 * store: listed masked with its ref (BC-1), revealed through the door variables have by a project admin
 * with the audit row naming who, when and from where, and refused to a member by name (BC-2), never
 * to an agent credential, which reads at the acting door (BC-3, `acting-secrets-e2e.test.ts` holds that
 * door's refusals: an undeclared secret, a reader the declaration does not name, a person's credential).
 * The testing and acting doors read the same stored value (BC-4), and the old value route answers a 308
 * naming the new door (BC-5). A secret is never injected into an environment, and its change and
 * delete at the variables door are refused by name, since its own door checks its sign-in and profiles.
 * Planted red by dropping `holdNamedSecret` from `writeSecret`: the list shows no row and the reveal
 * finds nothing; by letting `listVariables` take every scope: the injection case finds the secret.
 *
 * @direct-test-of packages/core/src/project-config/variables-read.ts
 * @direct-test-of packages/core/src/project-config/secret-routes.ts
 * @direct-test-of packages/core/src/project-config/secret-write.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { listVariables } from '../../src/project-config/index.js';
import { readProjectSecrets } from '../../src/project-config/secret-read.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';

const VALUE = 'cf-token-Zq8vN3pL5tR2wX7yK4mB9sD1';
const REF = 'secret://cloudflare/epod-token';
const w = { ownerId: '', memberId: '', projectId: '', owner: '', member: '', agent: '' };

const codeOf = (body: unknown): string | undefined => {
  const b = body as { code?: string; error?: { code?: string } };
  return b.error?.code ?? b.code;
};

const base = () => `/api/projects/${w.projectId}/variables`;

interface Listed {
  variables: {
    id: string;
    key: string;
    ref: string | null;
    sensitive: boolean;
    type: string;
    value: string | null;
    version: number;
  }[];
}

async function stored(token = w.owner, value = VALUE) {
  const res = await api(token, 'PUT', `/api/projects/${w.projectId}/secrets/cloudflare/epod-token`, {
    value,
  });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
}

async function theVariable() {
  const listed = (await api(w.owner, 'GET', base())).body as unknown as Listed;
  const v = listed.variables.find((x) => x.ref === 'cloudflare/epod-token');
  if (!v) throw new Error('the secret is not listed as a value');
  return v;
}

beforeEach(async () => {
  await truncateAll();
  w.ownerId = (await createTestUser({ verified: true })).id;
  w.memberId = (await createTestUser({ verified: true })).id;
  w.projectId = (await createTestProject(w.ownerId)).id;
  await addProjectMember(w.projectId, w.ownerId, 'admin');
  await addProjectMember(w.projectId, w.memberId, 'member');
  w.owner = await userToken(w.ownerId);
  w.member = await userToken(w.memberId);
  const box = await createTestDevice(w.ownerId);
  w.agent = (
    await mintPat({
      userId: w.ownerId,
      name: workspaceTokenNameFor(box, w.projectId),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [w.projectId],
      deviceId: box,
    })
  ).plaintext;
});

describe('BC-1: a secret stored through the old path is a masked sensitive value', () => {
  it('is listed with its ref and a mask, to an admin and to a member, and no value is in an audit row', async () => {
    await stored();
    for (const token of [w.owner, w.member]) {
      const listed = (await api(token, 'GET', base())).body as unknown as Listed;
      expect(listed.variables).toEqual([
        expect.objectContaining({
          key: REF,
          ref: 'cloudflare/epod-token',
          sensitive: true,
          type: 'secret',
          value: null,
        }),
      ]);
      expect(JSON.stringify(listed)).not.toContain(VALUE);
    }
    expect(
      JSON.stringify(await rows<Record<string, unknown>>(sql`SELECT * FROM project_variable_events`)),
    ).not.toContain(VALUE);
  });

  it('is never injected into an environment: the variables an environment is given leave it out', async () => {
    await stored();
    expect(await listVariables(w.projectId)).toEqual([]);
  });
});

describe('BC-2: a project admin reveals it, audited; a member is refused by name', () => {
  it('answers the value to the admin and writes who, when and from where, never the value', async () => {
    await stored();
    const v = await theVariable();
    const res = await api(w.owner, 'POST', `${base()}/${v.id}/reveal`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ key: REF, value: VALUE });
    expect(res.headers.get('cache-control')).toBe('no-store');
    const events = await rows<{
      act: string;
      key: string;
      actor_id: string;
      at: Date;
      detail: { from?: string };
    }>(sql`SELECT act, key, actor_id, at, detail FROM project_variable_events WHERE act = 'revealed'`);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ key: REF, actor_id: w.ownerId });
    expect(events[0]?.detail.from).toEqual(expect.any(String));
    expect(events[0]?.detail.from?.length).toBeGreaterThan(0);
    expect(events[0]?.at).toBeInstanceOf(Date);
    expect(
      JSON.stringify(await rows<Record<string, unknown>>(sql`SELECT * FROM project_variable_events`)),
    ).not.toContain(VALUE);
  });

  it('refuses a member by permission and writes no reveal row', async () => {
    await stored();
    const v = await theVariable();
    const res = await api(w.member, 'POST', `${base()}/${v.id}/reveal`);
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe('PERMISSION_FORBIDDEN');
    expect(JSON.stringify(res.body)).not.toContain(VALUE);
    const n = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM project_variable_events WHERE act = 'revealed'`,
    );
    expect(n[0]?.n).toBe('0');
  });

  it('refuses an agent credential at the reveal door, whatever it holds: it reads at the acting door', async () => {
    await stored();
    const v = await theVariable();
    const res = await api(w.agent, 'POST', `${base()}/${v.id}/reveal`);
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe('VARIABLE_VALUE_AGENT_REFUSED');
    expect(JSON.stringify(res.body)).not.toContain(VALUE);
  });
});

describe('BC-4: the testing and acting doors read the same stored value', () => {
  it('reads by ref what the reveal door answers', async () => {
    await stored();
    const v = await theVariable();
    const revealed = (await api(w.owner, 'POST', `${base()}/${v.id}/reveal`)).body as {
      value: string;
    };
    const read = await readProjectSecrets(w.projectId, [REF.replace('secret://', '')]);
    expect(read.ok && read.values.get('cloudflare/epod-token')).toBe(revealed.value);
  });
});

describe('BC-5: the old routes answer naming the new door', () => {
  it('redirects the old value path (308) to the list, naming the reveal door and no value', async () => {
    await stored();
    const v = await theVariable();
    const res = await api(w.owner, 'GET', `/api/projects/${w.projectId}/secrets/cloudflare/epod-token`);
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe(base());
    expect(res.body).toMatchObject({ code: 'SECRET_MOVED', variable: v.id });
    expect(JSON.stringify(res.body)).toContain(`/variables/${v.id}/reveal`);
    expect(JSON.stringify(res.body)).not.toContain(VALUE);
  });

  it('keeps the list answering, with the successor named in a header and the body', async () => {
    await stored();
    const res = await api(w.owner, 'GET', `/api/projects/${w.projectId}/secrets`);
    expect(res.status).toBe(200);
    expect(res.headers.get('link')).toContain('rel="successor-version"');
    expect(JSON.stringify(res.body)).toContain('/variables');
  });
});

describe('one row follows the secret through its own door', () => {
  it('moves its version and fingerprint on a rewrite, and leaves with the secret on a delete', async () => {
    await stored();
    const first = await theVariable();
    await stored(w.owner, `${VALUE}-rotated`);
    const second = await theVariable();
    expect(second.id).toBe(first.id);
    expect(second.version).toBe(first.version + 1);
    const del = await api(w.owner, 'DELETE', `/api/projects/${w.projectId}/secrets/cloudflare/epod-token`);
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(((await api(w.owner, 'GET', base())).body as unknown as Listed).variables).toEqual([]);
  });

  it('refuses a change or a delete at the variables door by name, pointing at the secret door', async () => {
    await stored();
    const v = await theVariable();
    const put = await api(w.owner, 'PUT', `${base()}/${v.id}`, { baseVersion: v.version, value: 'x'.repeat(24) });
    expect(put.status).toBe(409);
    expect(codeOf(put.body)).toBe('VARIABLE_NAMED_SECRET');
    expect(JSON.stringify(put.body)).toContain('/secrets/cloudflare/epod-token');
    const del = await api(w.owner, 'DELETE', `${base()}/${v.id}?baseVersion=${v.version}`);
    expect(del.status).toBe(409);
    expect(codeOf(del.body)).toBe('VARIABLE_NAMED_SECRET');
    expect(await theVariable()).toMatchObject({ id: v.id });
  });
});
