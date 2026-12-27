// ISS-2304: the admissible list of a workspace was three statements a project.
// @direct-test-of packages/core/src/devices/admissible.ts

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestIssue,
  createTestProject,
  createTestUser,
  seedOrg,
} from '../helpers/factories.js';

const PROJECTS = 8;
let ids: string[];

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  const owner = (await createTestUser({ verified: true })).id;
  const orgId = await seedOrg(owner);
  ids = [];
  for (let p = 0; p < PROJECTS; p++) {
    const projectId = (await createTestProject(owner, { orgId })).id;
    ids.push(projectId);
    for (let n = 1; n <= 4 + p; n++)
      await createTestIssue(projectId, owner, n, {
        status: 'open',
        priority: n % 2 ? 'high' : 'low',
        createdAt: new Date(Date.UTC(2026, 0, p + 1, n)),
      });
  }
}, 300_000);

afterAll(closeWorld);

async function sentBy<T>(read: () => Promise<T>): Promise<{ out: T; sent: string[] }> {
  const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => unknown } }).$client;
  const unsafe = client.unsafe;
  const sent: string[] = [];
  client.unsafe = (...args: unknown[]) => {
    sent.push(String(args[0]));
    return unsafe(...args);
  };
  try {
    return { out: await read(), sent };
  } finally {
    client.unsafe = unsafe;
  }
}

describe("the next work of a workspace's projects", () => {
  it('is read in statements that do not grow with the projects, each answered as alone', async () => {
    const { readAdmissibleForProjects } = await import('../../src/devices/admissible.js');
    const alone = [];
    for (const id of ids) alone.push(await readAdmissibleForProjects([id], 3));
    const { out, sent } = await sentBy(() => readAdmissibleForProjects(ids, 3));
    expect(out.items.map((i) => [i.projectId, i.issueKey])).toEqual(
      alone.flatMap((a) => a.items.map((i) => [i.projectId, i.issueKey])),
    );
    expect(out.items).toHaveLength(PROJECTS * 3);
    expect([...out.totals]).toEqual(alone.flatMap((a) => [...a.totals]));
    expect(sent.length, sent.map((s) => s.slice(0, 60)).join('\n')).toBeLessThanOrEqual(5);
  }, 120_000);
});
