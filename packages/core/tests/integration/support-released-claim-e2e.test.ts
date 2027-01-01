/**
 * @direct-test-of packages/core/src/support/released-claim.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { postClaimRefusal, releasedClaimRefusal } from '../../src/support/released-claim.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, truncateAll } from '../helpers/factories.js';
import { registerAllIntegrations, releaseWorld } from '../helpers/release-world.js';

const H = vi.hoisted(() => {
  const before = '0be4000000000000000000000000000000000001';
  const landed = 'dce6f354c0b7a1e2d3f4a5b6c7d8e9f0a1b2c3d4';
  const later = '3c9aa6900000000000000000000000000000e523';
  const holds: Record<string, readonly string[]> = {
    [before]: [before],
    [landed]: [landed, before],
    [later]: [later, landed, before],
  };
  return { before, landed, later, holds };
});

vi.mock('../../src/release-batch/ancestry-source.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/release-batch/ancestry-source.js')>()),
  ancestrySourceFor: async () => ({
    kind: 'box',
    why: 'the planted box',
    reader: {
      async ask(pairs: readonly { commit: string; release: string }[]) {
        return new Map(
          pairs.map((p) => {
            const held = H.holds[p.release];
            const read = held ? held.includes(p.commit) : { unread: 'no history' };
            return [`${p.commit}@${p.release}`, read] as const;
          }),
        );
      },
      witness: () => ({ via: 'source-host' }),
    },
  }),
}));

let projectId = '';
let ownerId = '';
const fx = releaseWorld(() => ({ projectId, ownerId }));

const said = async (text: string) => {
  const out = await releasedClaimRefusal(projectId, {
    text,
    path: '/facts',
    nothing: 'Nothing reached the thread.',
  });
  return out && !out.ok ? out.refusals[0] : null;
};

beforeAll(async () => {
  testEnv();
  registerAllIntegrations();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

let key = '';
beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await fx.declareProduction();
  const id = await fx.judgedRow(H.landed, new Date(Date.now() - 3 * 60 * 60_000).toISOString());
  key = String((await fx.displayIds([id]))[0]);
});

describe('a report saying released (ISS-2088)', () => {
  it('is refused where the build production serves stands before the landing, naming both', async () => {
    fx.serve(H.before);
    const refused = await said(`${key} is released.`);
    expect(refused).toMatchObject({ code: 'SUPPORT_RELEASED_NOT_SERVED', path: '/facts' });
    expect(refused?.detail).toContain(H.before.slice(0, 12));
    expect(refused?.detail).toContain(`${key}'s landing ${H.landed.slice(0, 12)}`);
    expect(refused?.detail).toContain('Nothing reached the thread.');
  });

  it('passes once the build served holds the landing', async () => {
    fx.serve(H.later);
    expect(await said(`${key} is released.`)).toBeNull();
  });

  it('naming nothing is held to the newest landing still waiting for its release', async () => {
    fx.serve(H.before);
    expect((await said('The release is live on production.'))?.detail).toContain(
      'name the issue or the release version',
    );
    expect(await said(`${key} landed and waits for its release.`)).toBeNull();

    await db.execute(sql`DELETE FROM issues WHERE project_id = ${projectId}`);
    expect(await said('The release is live on production.')).toBeNull();
  });

  it('is refused where nothing answers what production serves and no shipped release holds the work', async () => {
    await fx.declareProduction({}, 'none');
    expect((await said(`${key} is released.`))?.detail).toContain('could not be read');
  });
});

describe('an act on the source said to have released the work (ISS-2093 c2)', () => {
  const misses = [
    'A push to main is a release.',
    'Pushing to main puts it in production.',
    'The merge to main took it to production.',
    'Pushed to main, which triggers the production deploy.',
    'Push len main la release luon.',
  ];

  it('is refused by name while production lacks the work, and passes once it serves it', async () => {
    fx.serve(H.before);
    for (const text of misses) {
      expect((await said(`${key}: ${text}`))?.detail).toContain(`"${key}: ${text.slice(0, -1)}"`);
    }
    expect(await said(`${key} landed on main, waits for its release.`)).toBeNull();
    fx.serve(H.later);
    for (const text of misses) expect(await said(`${key}: ${text}`)).toBeNull();
  });
});

describe('an approval question to the release approver (ISS-2287 c54, FB-1859)', () => {
  // biome-ignore format: the planted posts stay on the one line the language directive covers
  const asked = ['Anh duyệt [bản 0.39.1](https://forge-dev.sidcorp.co/projects/sid-sso/releases/0.39.1) lên production không?', 'Do you approve 0.39.1 being deployed to production?'] as const; // i18n-allow: FB-1859 plants
  const posted = async (text: string) => {
    const out = await postClaimRefusal(projectId, { text });
    return out && !out.ok ? out.refusals[0]?.code : null;
  };

  it('is no released claim while production does not serve the landing, at the door both master-posts and master-draft-checks run', async () => {
    fx.serve(H.before);
    for (const text of asked) expect(await posted(text)).toBeNull();
    expect(await posted('Bản mới đã phát hành rồi nhé.')).toBe('SUPPORT_RELEASED_NOT_SERVED'); // i18n-allow: the c20 claim that stays refused
    expect(await posted('The new version is released.')).toBe('SUPPORT_RELEASED_NOT_SERVED');
  });
});
