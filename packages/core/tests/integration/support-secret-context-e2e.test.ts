/**
 * support.secret_link answers the Secrets page link of one declared slot's request (ISS-1348), and
 * refuses by name a profile or slot the project does not declare. What this file once also held, the
 * screen that filtered and vaulted a secret posted in a room, is gone (ISS-2111): a message is recorded
 * as written (`support-receiver-decides-e2e.test.ts`).
 *
 * @direct-test-of packages/core/src/support/secret-link.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { writeNamedSecret } from '../helpers/named-secret.js';
import { ChannelWorld, code } from '../helpers/support-channel.js';

const w = new ChannelWorld();

beforeAll(() => w.open(), 120_000);

afterAll(() => w.stop());

describe('ISS-1328: support.secret_link answers the link of one declared slot', () => {
  it('links the slot’s request on the Secrets page, and refuses by name what the project does not declare', async () => {
    const put = (path: string, body: unknown) =>
      api(w.owner, 'PUT', `/api/projects/${w.projectId}${path}`, body);
    // a profile names only stored values: the master declares a slot before its value is given
    for (const name of ['supplier', 'pgprints']) {
      const stored = await writeNamedSecret(
        w.owner,
        w.projectId,
        'stg',
        name,
        'placeholder-not-a-key',
      );
      expect(stored.status, JSON.stringify(stored.body)).toBe(201);
    }
    const variable = await api(w.owner, 'POST', `/api/projects/${w.projectId}/variables`, {
      key: 'DATABASE_URL',
      value: 'postgres://example.test/stg',
      environment: null,
      secret: false,
      protected: false,
    });
    expect(variable.status, JSON.stringify(variable.body)).toBeLessThan(300);
    const profile = await put('/testing-profiles/stg', {
      baseRevision: null,
      document: {
        $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
        version: 1,
        id: 'stg',
        actors: {
          supplier: {
            role: 'project-member',
            credential: 'secret://stg/supplier',
            // the sign-in judge-login composes the placeholder with (ISS-2413 c8)
            signIn: { loginRoute: '/api/auth/local', email: 'supplier@example.test' },
          },
        },
        services: {
          pgprints: { access: 'readwrite', credential: 'secret://stg/pgprints' },
          db: { access: 'readonly', credential: 'var://DATABASE_URL' },
        },
        limits: [],
      },
    });
    expect(profile.status, JSON.stringify(profile.body)).toBeLessThan(300);
    const [{ slug }] = (await rows<{ slug: string }>(
      sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
    )) as [{ slug: string }];

    const answers: Record<string, unknown>[] = [];
    const tries: Record<string, unknown>[] = [
      { profile: 'stg', service: 'pgprints' },
      { profile: 'stg', actor: 'supplier' },
      { profile: 'prod', service: 'pgprints' },
      { profile: 'stg', service: 'stripe' },
      { profile: 'stg', service: 'db' },
      { profile: 'stg' },
      { profile: 'stg', actor: 'supplier', service: 'pgprints' },
      // a name the slot regex takes that an object's prototype also answers
      { profile: 'stg', actor: 'constructor' },
      { profile: 'stg', service: 'toString' },
    ];
    await w.ask(w.chat.bob, 'Mình gửi key PGPrints test thế nào?', async (m, act) => {
      for (const t of tries)
        answers.push(
          await act({
            action: 'secret_link',
            thread: m.thread,
            why: 'The tests call PGPrints with it',
            kind: 'testing',
            ...t,
          }),
        );
      return undefined;
    });
    const [service, actor, ...refused] = answers;
    expect(service).toMatchObject({
      link: expect.stringMatching(
        new RegExp(`/projects/${slug}/settings\\?tab=variables&ask=[0-9a-f-]{36}$`),
      ),
      kind: 'testing',
      slot: { profile: 'stg', service: 'pgprints' },
    });
    expect(String(service?.says)).toContain('never ask anyone to rotate it');
    expect(actor).toMatchObject({ slot: { actor: 'supplier' } });
    expect(String(actor?.link)).not.toBe(String(service?.link));
    expect(refused.map(code)).toEqual([
      'SUPPORT_SECRET_PROFILE_UNKNOWN',
      'SUPPORT_SECRET_SLOT_UNKNOWN',
      'SUPPORT_SECRET_SLOT_VARIABLE',
      'SUPPORT_SECRET_SLOT_ONE',
      'SUPPORT_SECRET_SLOT_ONE',
      'SUPPORT_SECRET_SLOT_UNKNOWN',
      'SUPPORT_SECRET_SLOT_UNKNOWN',
    ]);
    expect(JSON.stringify(refused[1])).toContain(
      'declares no service stripe; it declares actor supplier, service db, service pgprints',
    );
  });
});
