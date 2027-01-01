// @direct-test-of packages/core/src/project-config/variables-read.ts
// @direct-test-of packages/core/src/project-config/secret-routes.ts
// @direct-test-of packages/core/src/project-config/secret-write.ts
// @direct-test-of packages/core/src/project-config/handed-secrets.ts
// @direct-test-of packages/core/src/integrations/rocketchat/outbound.ts
// @direct-test-of packages/core/src/jobs/job-system-prompt.ts

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { FIXED_REPLY_CONSTANT, sendFixedReply } from '../../src/integrations/rocketchat/index.js';
import { buildJobSystemPrompt } from '../../src/jobs/job-system-prompt.js';
import { logger } from '../../src/lib/logger.js';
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
import { writeNamedSecret } from '../helpers/named-secret.js';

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
    valueAt?: string[];
  }[];
}

async function stored(token = w.owner, value = VALUE) {
  const res = await writeNamedSecret(token, w.projectId, 'cloudflare', 'epod-token', value);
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
          secret: true,
          value: null,
        }),
      ]);
      expect(JSON.stringify(listed)).not.toContain(VALUE);
    }
    expect(
      JSON.stringify(
        await rows<Record<string, unknown>>(sql`SELECT * FROM project_variable_events`),
      ),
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
      at: Date | string;
      detail: { from?: string };
    }>(
      sql`SELECT act, key, actor_id, at, detail FROM project_variable_events WHERE act = 'revealed'`,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ key: REF, actor_id: w.ownerId });
    expect(events[0]?.detail.from).toEqual(expect.any(String));
    expect(events[0]?.detail.from?.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(String(events[0]?.at)))).toBe(false);
    expect(
      JSON.stringify(
        await rows<Record<string, unknown>>(sql`SELECT * FROM project_variable_events`),
      ),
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

  it('answers an agent credential holding env.manage at the reveal door, logged with its credential (ISS-2359)', async () => {
    await stored();
    const v = await theVariable();
    const res = await api(w.agent, 'POST', `${base()}/${v.id}/reveal`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ value: VALUE });
    const read = await rows<{ token: string | null }>(
      sql`SELECT actor_token_id::text AS token FROM project_variable_events WHERE act = 'revealed'`,
    );
    expect(read).toHaveLength(1);
    expect(read[0]?.token).not.toBeNull();
  });
});

describe('BC-2: an agent without the write right is refused naming who holds it and the call', () => {
  it('names the holder and the direct write, with no approval step', async () => {
    const agent = await createTestUser({ kind: 'agent' });
    await addProjectMember(w.projectId, agent.id, 'member');
    await db.execute(sql`UPDATE users SET display_name = 'Ada Owner' WHERE id = ${w.ownerId}`);
    const res = await api(await userToken(agent.id), 'POST', base(), {
      key: 'API_TOKEN',
      value: 'whatever-long',
      secret: true,
      environment: null,
      protected: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(codeOf(res.body)).toBe('PERMISSION_FORBIDDEN');
    const said = JSON.stringify(res.body);
    expect(said).toContain('held here by Ada Owner');
    expect(said).toContain(`POST ${base()}`);
    expect(said).toContain('no approval');
    expect(said).toContain('{ key, value, environment, secret: true, protected }');
  });
});

describe('a proposal body the door refuses is answered with the shape it takes', () => {
  it('teaches secret, never the retired type', async () => {
    const res = await api(w.owner, 'POST', `${base()}/proposals`, { type: 'secret' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    const said = JSON.stringify(res.body);
    expect(said).toContain('act: set | delete, key, environment, secret?, protected?');
  });
});

describe('a variable write the door refuses is answered with the shape it takes', () => {
  it('teaches secret on a create', async () => {
    const res = await api(w.owner, 'POST', base(), { type: 'secret' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(JSON.stringify(res.body)).toContain('| null, secret: true | false, protected, issue?');
  });

  it('teaches secret on a change', async () => {
    const res = await api(w.owner, 'PUT', `${base()}/${w.projectId}`, { type: 'secret' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(JSON.stringify(res.body)).toContain('{ baseVersion, value?, secret?, protected? }');
  });
});

describe('BC-4: the testing and acting doors read the same stored value', () => {
  it('reads by ref what the reveal door answers', async () => {
    await stored();
    const v = await theVariable();
    const revealed = (await api(w.owner, 'POST', `${base()}/${v.id}/reveal`)).body as {
      value: string;
    };
    const read = await readProjectSecrets(w.projectId, [REF]);
    expect(read.ok && read.values.get(REF)).toBe(revealed.value);
  });
});

describe('BC-5: the old routes answer naming the new door', () => {
  it('redirects the old value path (308) to the list, naming the reveal door and no value', async () => {
    await stored();
    const v = await theVariable();
    const res = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/secrets/cloudflare/epod-token`,
    );
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe(base());
    expect(res.body).toMatchObject({ code: 'SECRET_MOVED', variable: v.id });
    expect(JSON.stringify(res.body)).toContain(`/variables/${v.id}/reveal`);
    expect(JSON.stringify(res.body)).not.toContain(VALUE);
  });

  it('redirects the old list (308) to the variables door, which names where each value is read', async () => {
    await stored();
    const res = await api(w.owner, 'GET', `/api/projects/${w.projectId}/secrets`);
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe(base());
    expect(res.headers.get('link')).toContain('rel="successor-version"');
    expect((await theVariable()).valueAt).toEqual([]);
  });

  it('refuses the old write by name with the one route that replaced it, and writes nothing (ISS-2411)', async () => {
    const old = `/api/projects/${w.projectId}/secrets/cloudflare/epod-token`;
    for (const method of ['PUT', 'PATCH'] as const) {
      const res = await api(w.owner, method, old, { value: VALUE });
      expect(res.headers.get('location'), method).toBeNull();
      expect(JSON.stringify(res.body)).toContain('VARIABLE_SECRET_ROUTE_MOVED');
      expect(JSON.stringify(res.body)).toContain(
        method === 'PUT' ? `POST /api/projects/${w.projectId}/variables` : 'PATCH /api/projects/',
      );
      expect(JSON.stringify(res.body)).not.toContain(VALUE);
    }
    const read = await readProjectSecrets(w.projectId, [REF]);
    expect(read.ok).toBe(false);
  });
});

describe('ISS-2407: one kind of entry, one read', () => {
  it('refuses `type` by name, naming secret, and writes nothing', async () => {
    const res = await api(w.owner, 'POST', base(), {
      key: 'OLD_SHAPE',
      value: 'x'.repeat(24),
      type: 'plain',
      environment: null,
      protected: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(JSON.stringify(res.body)).toContain('`type` was removed (ISS-2407): send secret');
    const list = await api(w.owner, 'GET', base());
    expect(JSON.stringify(list.body)).not.toContain('OLD_SHAPE');
  });

  it('carries requests and declared slots on the list, and moves the old page read to it (308)', async () => {
    const list = await api(w.owner, 'GET', base());
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body).toMatchObject({ requests: [], groups: expect.any(Array) });
    const old = await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/secrets`);
    expect(old.status).toBe(308);
    expect(old.body).toMatchObject({ code: 'SECRET_MOVED', listAt: `GET ${base()}` });
  });
});

describe('BC-2: GET .../reveal is the same audited door', () => {
  it('answers an admin and an agent key holding env.manage, records each read, and refuses a member by name', async () => {
    await stored();
    const v = await theVariable();
    const at = `${base()}/${v.id}/reveal`;
    const res = await api(w.owner, 'GET', at);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ value: VALUE });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(codeOf((await api(w.member, 'GET', at)).body)).toBe('PERMISSION_FORBIDDEN');
    const agent = await api(w.agent, 'GET', at);
    expect(agent.status, JSON.stringify(agent.body)).toBe(200);
    const n = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM project_variable_events WHERE act = 'revealed'`,
    );
    expect(n[0]?.n).toBe('2');
  });
});

describe('BC-1: no log line holds a sensitive value', () => {
  it('through a write, a rewrite, a reveal, a copy and a refused read', async () => {
    const lines: string[] = [];
    const keep = (...args: unknown[]) => {
      lines.push(JSON.stringify(args));
    };
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(keep as never),
    );
    try {
      await stored();
      await stored(w.owner, `${VALUE}-rotated`);
      const v = await theVariable();
      await api(w.owner, 'GET', `${base()}/${v.id}/reveal`);
      await api(w.owner, 'POST', `${base()}/${v.id}/copy`);
      await api(w.member, 'GET', `${base()}/${v.id}/reveal`);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain(VALUE);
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
    const old = await api(
      w.owner,
      'DELETE',
      `/api/projects/${w.projectId}/secrets/cloudflare/epod-token`,
    );
    expect(old.status, JSON.stringify(old.body)).toBe(308);
    const at = `${base()}/${second.id}?baseVersion=${second.version}`;
    const del = await api(w.owner, 'DELETE', at);
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(((await api(w.owner, 'GET', base())).body as unknown as Listed).variables).toEqual([]);
  });

  it('is changed and removed at the variables door as a value, its shape held by name', async () => {
    await stored();
    const v = await theVariable();
    const bodies = [{ secret: false, value: 'x'.repeat(24) }, { protected: true }, {}];
    for (const body of bodies) {
      const at = `${base()}/${v.id}`;
      const res = await api(w.owner, 'PUT', at, { baseVersion: v.version, ...body });
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(codeOf(res.body)).toBe('VARIABLE_NAMED_SECRET');
    }
    const put = await api(w.owner, 'PUT', `${base()}/${v.id}`, {
      baseVersion: v.version,
      value: `${VALUE}-changed`,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(JSON.stringify(put.body)).not.toContain(VALUE);
    expect(await theVariable()).toMatchObject({ id: v.id, version: v.version + 1 });
    const stale = await api(w.owner, 'PUT', `${base()}/${v.id}`, {
      baseVersion: v.version,
      value: `${VALUE}-again`,
    });
    expect(stale.status).toBe(409);
    expect(codeOf(stale.body)).toBe('VARIABLE_STALE');
    const read = await readProjectSecrets(w.projectId, ['secret://cloudflare/epod-token']);
    expect(read.ok && read.values.get('secret://cloudflare/epod-token')).toBe(`${VALUE}-changed`);
  });
});

describe('BC-1: no composed prompt and no room post holds a sensitive value', () => {
  it('masks a value a person wrote into an always-carried rule out of the job prompt', async () => {
    await stored();
    const rule = await api(w.owner, 'PUT', `/api/projects/${w.projectId}/knowledge/leak-probe`, {
      title: 'Leak probe',
      body: `Deploy with the token ${VALUE} every time.`,
      kind: 'rule',
      injection: 'always',
      source: 'ISS-2321',
      scope: 'this test',
      recheckWhen: 'the prompt composer changes',
    });
    expect(rule.status, JSON.stringify(rule.body)).toBeLessThan(300);
    const built = await buildJobSystemPrompt({
      projectId: w.projectId,
      issueId: null,
      step: 'drive',
      policy: { status: 'in_progress', deniedTools: [] } as never,
      subject: 'probe',
    });
    expect(built.systemPrompt.includes(VALUE)).toBe(false);
    expect(built.systemPrompt).toContain('Deploy with the token [secret cloudflare/epod-token]');
  });

  it('masks it out of a room post, the words and the attachment, a verbatim one included', async () => {
    await stored();
    const sent: unknown[] = [];
    let posted: { text?: string } | undefined;
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation((async (
      _url: unknown,
      init?: { body?: unknown },
    ) => {
      sent.push(init?.body);
      return Response.json({ success: true, message: { _id: 'm1' } });
    }) as never);
    try {
      const auth = { serverUrl: 'https://chat.example.test', authToken: 'bot-token', userId: 'b' };
      posted = await sendFixedReply(
        {
          kind: 'rest',
          projectId: w.projectId,
          auth: auth as never,
          rid: 'R1',
          verbatim: true,
          attachments: [{ text: `again ${VALUE}` }],
        },
        `the token is ${VALUE}`,
        FIXED_REPLY_CONSTANT,
      );
    } finally {
      fetched.mockRestore();
    }
    expect(sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent)).not.toContain(VALUE);
    expect(posted?.text).toBe('the token is [secret cloudflare/epod-token]');
    expect(JSON.stringify(sent)).toContain('[secret cloudflare/epod-token]');
  });
});
