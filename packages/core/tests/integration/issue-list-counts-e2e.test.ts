/**
 * ISS-2145 / REQ-147: the Issues page's status counts and its rows are one query. `withBuckets`
 * counts under every filter but status, so the count a status chip shows equals the rows that
 * status filter lists, also under `source` (provenance: a detector key, never the title's words).
 * Closed and dropped are counted apart.
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, type Doc, ok, requester, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let say: ReturnType<typeof requester>;
let projectId = '';
const AT = new Date(Date.UTC(2026, 11, 20, 10, 0, 0));
// [seq, status, filed by a detector, title]
const SEED: [number, string, boolean, string?][] = [
  [1, 'closed', false],
  [2, 'closed', false],
  [3, 'dropped', false],
  [4, 'open', false],
  [5, 'draft', false],
  [6, 'draft', true, 'Add a check: when revising a rule, replace the old wording'],
  [7, 'draft', true, 'Auto-filed under another title'],
  // a person's draft titled like a check is still a person's: provenance decides, not the words
  [8, 'draft', false, 'Add a check: typed by a person'],
];

beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, type Doc, ok, requester, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let say: ReturnType<typeof requester>;
let projectId = '';
const AT = new Date(Date.UTC(2026, 11, 20, 10, 0, 0));
const SEED: [number, string, string?][] = [
  [1, 'closed'],
  [2, 'closed'],
  [3, 'dropped'],
  [4, 'open'],
  [5, 'draft'],
  [6, 'draft', 'Add a check: when revising a rule, replace the old wording'],
  [7, 'draft', 'Add a check: another automatic one'],
  // a check title past draft is a person's work now, never hidden
  [8, 'open', 'Add a check: taken up'],
];

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const owner = (await createTestUser({ verified: true })).id;
  say = requester(app, { owner: await signUserToken(owner) });
  projectId = (await createTestProject(owner)).id;
  for (const [seq, status, auto, title] of SEED) {
    const { id } = await createTestIssue(projectId, owner, seq, { status, createdAt: AT });
    if (title) await db.execute(sql`UPDATE issues SET title = ${title} WHERE id = ${id}`);
    if (auto) await db.execute(sql`UPDATE issues SET detector_key = ${`lesson-check/${seq}`} WHERE id = ${id}`);
  }
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const search = async (qs: string) =>
  ok(await say('owner', 'GET', `/api/projects/${projectId}/issues/search?withBuckets=1&limit=200&${qs}`));
const bucketsOf = (body: Doc) => (body.buckets as { byStatus: Record<string, number> }).byStatus;

describe('the status counts are the rows of their filter', () => {
  it.each(['closed', 'dropped', 'open', 'draft'])('%s: its bucket equals the rows it lists, under each source', async (status) => {
    for (const source of ['', '&source=auto', '&source=manual']) {
      const body = await search(`status=${status}${source}`);
      expect(bucketsOf(body)[status] ?? 0).toBe((body.items as Doc[]).length);
    }
  });

  it('counts closed and dropped apart', async () => {
    const by = bucketsOf(await search(''));
    expect(by.closed).toBe(2);
    expect(by.dropped).toBe(1);
  });

  it('splits drafts by provenance, and the counts follow', async () => {
    expect(bucketsOf(await search('source=auto')).draft).toBe(2);
    expect(bucketsOf(await search('source=manual')).draft).toBe(2);
    expect(bucketsOf(await search('')).draft).toBe(4);
  });
});
