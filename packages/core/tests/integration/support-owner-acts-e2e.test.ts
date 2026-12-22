import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/support/owner-consent.ts
// @direct-test-of packages/core/src/support/owner-credential.ts
// @direct-test-of packages/core/src/support/owner-routes.ts
//
// ISS-1013, ISS-1047 on the one path (ISS-2027): a project admin keeps the owner's credential per
// product at its own door and nothing reads it back; no room names an owner's own room any more, so
// an owner consent is refused by name and the owner's own door (the credential) stays.

const w = new AgentWorld();
const OWNER_TOKEN = 'agf_owner_chuongld_0123456789abcdef';
let agenfold = '';
const path = () => `/api/projects/${w.projectId}/support/owner-credentials`;

beforeAll(async () => {
  await w.openAgent();
  const bound = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'support-api',
    displayName: 'Agenfold',
    config: { baseUrl: 'http://127.0.0.1:9/api' },
    secrets: { headers: { 'X-Api-Key': 'agf_scoped_read_key_9876543210' } },
    bindings: [
      {
        projectId: w.projectId,
        role: 'service',
        target: {
          provider: 'support-api',
          label: 'agenfold',
          tools: [
            {
              name: 'create_organization',
              kind: 'owner',
              method: 'POST',
              path: '/organizations',
              summary: 'create an organization, as the owner',
              params: {
                name: { in: 'body', description: 'the organization name', required: true },
              },
            },
          ],
        },
      },
    ],
  });
  expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  const [b] = await rows<{ id: string }>(sql`
    SELECT id FROM integration_bindings
     WHERE project_id = ${w.projectId}::uuid AND provider = 'support-api' AND label = 'agenfold'`);
  agenfold = String(b?.id);
  await w.settleWarm();
}, 120_000);

afterAll(() => w.stop());

describe('the owner credential door', () => {
  it('keeps it for a project admin only, lists only whether it is kept, and seals it', async () => {
    const before = await api(w.owner, 'GET', path());
    expect(before.body.credentials).toContainEqual({
      bindingId: agenfold,
      product: 'agenfold',
      kept: false,
      updatedAt: null,
      ended: null,
    });
    const stranger = await api(w.stranger, 'PUT', `${path()}/${agenfold}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(stranger.status).toBe(403);
    const shape = await api(w.owner, 'PUT', `${path()}/${agenfold}`, { token: OWNER_TOKEN });
    expect(shape.status, JSON.stringify(shape.body)).toBe(400);
    const around = await api(
      w.owner,
      'PUT',
      `/api/projects/${w.projectId}/secrets/owner-acts/binding-${agenfold}`,
      { value: JSON.stringify({ headers: { Authorization: `Bearer ${OWNER_TOKEN}` } }) },
    );
    expect(around.status, JSON.stringify(around.body)).toBe(422);
    const kept = await api(w.owner, 'PUT', `${path()}/${agenfold}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(kept.body).toMatchObject({ bindingId: agenfold, product: 'agenfold', kept: true });
    const after = await api(w.owner, 'GET', path());
    for (const read of [kept, after]) expect(JSON.stringify(read.body)).not.toContain(OWNER_TOKEN);
    const [stored] = await rows<{ value: string }>(sql`
      SELECT encode(value_enc, 'escape') AS value FROM project_secrets
       WHERE project_id = ${w.projectId}::uuid AND scope = 'owner-acts'`);
    expect(stored?.value).not.toContain(OWNER_TOKEN);
  });

  it('keeps one credential of one kind, and no refresh token for a binding that declares no sign-in', async () => {
    for (const body of [
      {
        headers: { 'X-Api-Key': 'agf_both_0123456789' },
        oauth: { accessToken: 'agf_both_at_0123' },
      },
      {},
    ]) {
      const refused = await api(w.owner, 'PUT', `${path()}/${agenfold}`, body);
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(JSON.stringify(refused.body)).toContain('exactly one of headers');
    }
    const oauth = await api(w.owner, 'PUT', `${path()}/${agenfold}`, {
      oauth: { accessToken: 'cat_at_0123456789', refreshToken: 'cat_rt_0123456789' },
    });
    expect(oauth.status, JSON.stringify(oauth.body)).toBe(422);
    expect(JSON.stringify(oauth.body)).toContain('SUPPORT_OWNER_SIGN_IN_UNDECLARED');
  });
});

describe('an owner consent in a room', () => {
  it('is refused by name in any room, since none names an owner room, and records nothing', async () => {
    let out: Record<string, unknown> = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, 'yes, use my account for Catalog'),
      async (_t, act, message) => {
        out = await act({
          action: 'owner_consent',
          thread: message().thread,
          message: message().message,
          decision: 'give',
        });
      },
    );
    expect(code(out), JSON.stringify(out)).toBe('SUPPORT_OWNER_OTHER_ROOM');
    expect(
      await rows(sql`SELECT 1 FROM support_owner_consents WHERE project_id = ${w.projectId}::uuid`),
    ).toEqual([]);
  });
});
