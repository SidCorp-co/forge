import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the source host's token are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { randomUUID } from 'node:crypto';
import { OPERATIONS_ACTION_GRANT } from '@forge/contracts/support-operations';
import { db } from '../../src/db/client.js';
import { getStorage } from '../../src/integrations/index.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import {
  createTestFeedback,
  createTestIssue,
  createTestRequirement,
  rows,
} from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld, type Turn } from '../helpers/support-world.js';

/**
 * @direct-test-of packages/core/src/support/ops-acts.ts
 * @direct-test-of packages/core/src/support/ops-reads.ts
 * @direct-test-of packages/core/src/support/checks.ts
 */

// FB-448 (ISS-844), ISS-999, ISS-1481, ISS-1483: the reads an operations room makes of a project's tracker
// (issues with their notes and attachments, releases, requirements, projects), and that no free-text
// field of any read hands the room an internal word or handle. The room is the organization's shared one.

const w = new SupportWorld();
let chat: StandInRocketChat;
let slug = '';
// ISS-1481: a page holding a credential, longer than the 6000 characters a read carries
const SECRET_PAGE = `<p>token ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5</p>${'y'.repeat(7000)}`;

/** Run `model` on the next turn the operations room's asker starts, and wait until it ran. */
async function onOpsTurn(
  fire: () => Promise<unknown>,
  model: (
    turn: Turn,
    act: (a: Record<string, unknown>) => Promise<Record<string, unknown>>,
  ) => Promise<void>,
): Promise<Turn> {
  let seen: Turn | null = null;
  let done = false;
  w.box.model = async (turn, act) => {
    if (seen || !turn.messages.some((m) => m.from !== 'forge')) return;
    seen = turn;
    await model(turn, act);
    done = true;
  };
  await fire();
  await expect.poll(() => done, { timeout: 20_000 }).toBe(true);
  return seen as unknown as Turn;
}
const ask = () => chat.sayIn(chat.rid3, chat.alice, '@supportbot where does the tracker stand?');

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [p] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  slug = String(p?.slug);
  const seven = await createTestIssue(w.projectId, w.ownerId, 7, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  for (const [body, ago] of [
    ['Root cause found in the sync job.', 120],
    ['Fix verified on staging; waiting on the release.', 60],
  ] as const) {
    await db.execute(sql`
      INSERT INTO comments (issue_id, author_id, body, created_at)
      VALUES (${seven.id}, ${w.ownerId}, ${body}, now() - make_interval(secs => ${ago}))`);
  }
  // ISS-1481: that page and a picture, attached to the issue
  for (const [name, mime, bytes] of [
    ['Loai Nghi Phep.html', 'text/html', Buffer.from(SECRET_PAGE)],
    ['mock.png', 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47])],
  ] as const) {
    const { path } = await getStorage().put(`iss1481/${randomUUID()}/${name}`, bytes, mime);
    await db.execute(sql`
      INSERT INTO issue_attachments (issue_id, uploader_id, name, path, mime, size)
      VALUES (${seven.id}, ${w.ownerId}, ${name}, ${path}, ${mime}, ${bytes.length})`);
  }
  await createTestRequirement(w.projectId, 10, 'Orders sync to the warehouse nightly');
  await w.bind({ product: 'Agenfold, the agent workspace', readers: 'team' });
  await w.bindSharedRoom();
  await db.execute(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, ${chat.alice.userId}, ${w.ownerId}, 'channel_email_match')`);
}, 120_000);

afterAll(() => w.stop());

describe("an operations room reads a project's tracker (FB-448)", () => {
  it('answers from issues, releases and requirements', async () => {
    const out: Record<string, Record<string, unknown>> = {};
    await onOpsTurn(ask, async (_t, act) => {
      out.issues = await act({ action: 'issues', project: slug });
      const key = (out.issues.issues as { key: string }[])[0]?.key;
      out.one = await act({ action: 'issues', project: slug, key });
      out.releases = await act({ action: 'releases', project: slug });
      out.requirements = await act({ action: 'requirements', project: slug });
      out.projects = await act({ action: 'projects' });
    });
    for (const [read, body] of Object.entries(out)) {
      expect(JSON.stringify(body), read).not.toContain('OPS_NOT_AN_OPERATIONS_ROOM');
    }
    expect(out.issues).toMatchObject({
      project: slug,
      issues: [
        expect.objectContaining({ key: expect.stringMatching(/-7$/), status: 'in_progress' }),
      ],
    });
    // ISS-999: one issue named by its key carries its latest notes, newest first; a list carries none
    expect(out.one).toMatchObject({
      issues: [
        expect.objectContaining({
          notes: [
            expect.objectContaining({ text: 'Fix verified on staging; waiting on the release.' }),
            expect.objectContaining({ text: 'Root cause found in the sync job.' }),
          ],
          handoffs: [],
        }),
      ],
    });
    expect(JSON.stringify(out.issues)).not.toContain('Root cause found');
    // ISS-1481: the one-issue read lists its attachments: a page with its text cut at 6000
    // characters and the room's secret taken out, a picture by name alone; a list carries none
    const one = (out.one?.issues ?? []) as { attachments?: Record<string, unknown>[] }[];
    const files = one[0]?.attachments;
    expect(files).toEqual([
      {
        name: 'Loai Nghi Phep.html',
        mime: 'text/html',
        size: Buffer.byteLength(SECRET_PAGE),
        text: expect.stringContaining('<p>token '),
        truncated: true,
      },
      { name: 'mock.png', mime: 'image/png', size: 4 },
    ]);
    // cut before it is scrubbed, so the secret's replacement can only shorten the text
    const pageText = String(files?.[0]?.text);
    expect(pageText.length).toBeGreaterThan(5900);
    expect(pageText.length).toBeLessThanOrEqual(6000);
    expect(JSON.stringify(files)).not.toContain('ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5');
    expect(JSON.stringify(out.issues)).not.toContain('Loai Nghi Phep');
    expect(out.releases).toMatchObject({ project: slug, releases: [] });
    expect(out.requirements).toMatchObject({
      project: slug,
      requirements: [
        { key: 'REQ-10', title: 'Orders sync to the warehouse nightly', status: 'draft' },
      ],
    });
    expect(JSON.stringify(out.projects)).toContain(slug);
  });

  // ISS-1483 (dev.864, ninth round): a room is handed no master, team, judge or handle through a TITLE
  // or a name either. The guard is derived from the read acts: it enumerates every read the operations
  // grant declares, so a new read act with no poisoned call below turns the first assertion red, and
  // each call runs over rows whose every free-text field is poisoned.
  it('hands no internal word or handle through any free-text field of any read act', async () => {
    const WORDS = /\b(?:master|orchestrator|judge|steward|qa run)\b/i;
    const HANDLES = /ISS-9999|9e174d4534ab|PAT_PROJECT_OUTSIDE_FENCE/;
    const poison =
      'the master, orchestrator, judge, steward, a qa run: ISS-9999 9e174d4534ab PAT_PROJECT_OUTSIDE_FENCE';
    await db.execute(sql`UPDATE issues SET title = ${poison} WHERE project_id = ${w.projectId}`);
    await db.execute(
      sql`UPDATE requirements SET title = ${poison} WHERE project_id = ${w.projectId}`,
    );
    await db.execute(sql`UPDATE projects SET name = ${poison} WHERE id = ${w.projectId}::uuid`);
    await db.execute(
      sql`UPDATE comments SET body = ${poison} WHERE issue_id IN (SELECT id FROM issues WHERE project_id = ${w.projectId})`,
    );
    await db.execute(
      sql`UPDATE issue_attachments SET name = ${`${poison}.html`} WHERE issue_id IN (SELECT id FROM issues WHERE project_id = ${w.projectId})`,
    );
    await createTestFeedback(w.projectId, w.ownerId, 3);
    await db.execute(sql`UPDATE feedback SET title = ${poison} WHERE project_id = ${w.projectId}`);
    const calls: Record<string, (key: string) => Record<string, unknown>> = {
      projects: () => ({ action: 'projects' }),
      issues: (key) => ({ action: 'issues', project: slug, key }),
      releases: () => ({ action: 'releases', project: slug }),
      requirements: () => ({ action: 'requirements', project: slug }),
      feedback: () => ({ action: 'feedback', project: slug }),
    };
    const reads = Object.entries(OPERATIONS_ACTION_GRANT)
      .filter(([, grant]) => grant === 'read')
      .map(([action]) => action)
      .sort();
    expect(Object.keys(calls).sort(), 'a read act with no poisoned call here').toEqual(reads);
    const out: Record<string, unknown> = {};
    await onOpsTurn(ask, async (_t, act) => {
      const list = await act({ action: 'issues', project: slug });
      const key = (list.issues as { key: string }[])[0]?.key as string;
      out.list = list;
      for (const [action, call] of Object.entries(calls)) out[action] = await act(call(key));
    });
    // a note or an attachment's text is marked internal and stays in words, with its handles stripped
    const withoutRecords = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(withoutRecords)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v as Record<string, unknown>)
                .filter(([k]) => k !== 'text')
                .map(([k, x]) => [k, withoutRecords(x)]),
            )
          : v;
    for (const [read, body] of Object.entries(out)) {
      expect(JSON.stringify(body), `${read} hands a handle`).not.toMatch(HANDLES);
      expect(JSON.stringify(withoutRecords(body)), `${read} hands an internal word`).not.toMatch(
        WORDS,
      );
    }
    expect(JSON.stringify(out.issues)).toContain('an issue');
  });
});
