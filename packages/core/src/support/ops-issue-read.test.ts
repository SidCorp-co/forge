/**
 * ISS-1749: a room's one-issue read by key carries the issue's description, the requirement a person
 * wrote, scrubbed for the room and clipped with a note where cut. The list read carries no description.
 *
 * @direct-test-of packages/core/src/support/ops-reads.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  peer: false,
  description: null as string | null,
  rows: [] as Record<string, unknown>[],
}));

vi.mock('./ops-scope.js', () => ({
  readableProject: async () => ({
    ok: true,
    value: { id: 'p1', slug: 'sid-growth', issuePrefix: 'ISS', peer: world.peer },
  }),
}));
vi.mock('../issues/index.js', () => ({
  listIssues: async () => ({ ok: true, rows: world.rows, total: world.rows.length, buckets: null }),
  findIssueById: async () => ({ id: 'i1', description: world.description }),
  readIssueAttachments: async () => [],
}));
vi.mock('../comments/index.js', () => ({ recentIssueNotes: async () => [] }));
vi.mock('../pipeline/index.js', () => ({ getIssueContexts: async () => [] }));
vi.mock('./ops-assignees.js', () => ({
  assigneesOf: async (rows: { id: string; assigneeId?: string }[]) =>
    new Map(rows.filter((r) => r.assigneeId).map((r) => [r.id, 'Jarvis'])),
}));
vi.mock('./ops-waiting.js', () => ({ waitingOf: async () => new Map() }));
vi.mock('./thread.js', () => ({
  // the room's scrub stands in: the planted secret must not reach the room
  scrubbedForRoom: async (_room: unknown, text: string) =>
    text.split('TOKEN-abc123').join('[secret]'),
}));
vi.mock('../devices/index.js', () => ({}));
vi.mock('../release-batch/index.js', () => ({}));
vi.mock('../requirements/index.js', () => ({}));
vi.mock('./grants.js', () => ({ readersOf: async () => 'team' }));
vi.mock('./ops-release-holds.js', () => ({}));

import { issuesRead } from './ops-reads.js';

const room = {} as RoomRow;
const row = {
  id: 'i1',
  issSeq: 103,
  title: 'Sign-in page',
  status: 'open',
  priority: 'high',
};

async function readOne() {
  world.rows = [row];
  const out = await issuesRead(room, { project: 'sid-growth', key: 'ISS-103' });
  if (!out.ok) throw new Error('read refused');
  return out.value as { issues: Record<string, unknown>[] };
}

beforeEach(() => {
  world.description = null;
  world.rows = [];
  world.peer = false;
});

describe("a room's one-issue read carries the issue's description (ISS-1749)", () => {
  it('reads the description of the one issue asked for by key', async () => {
    world.description =
      'Customers reset the password from the sign-in page. Show a link, not a form.';
    const { issues } = await readOne();
    expect(issues[0]?.description).toBe(
      'Customers reset the password from the sign-in page. Show a link, not a form.',
    );
  });

  it('scrubs the description for the room, so a secret in it never reaches the read', async () => {
    world.description = 'Use key TOKEN-abc123 for the sandbox, then reset the page.';
    const { issues } = await readOne();
    expect(JSON.stringify(issues[0])).not.toContain('TOKEN-abc123');
    expect(issues[0]?.description).toBe('Use key [secret] for the sandbox, then reset the page.');
  });

  it('clips a long description and says where it was cut', async () => {
    world.description = 'x'.repeat(5000);
    const { issues } = await readOne();
    const said = issues[0]?.description as string;
    expect(said.startsWith('x'.repeat(4000))).toBe(true);
    expect(said.length).toBeLessThan(5000);
    expect(said).toContain('(cut at 4000 characters)');
  });

  it('answers null where the issue has no description, and no clip note', async () => {
    world.description = null;
    const { issues } = await readOne();
    expect(issues[0]).toHaveProperty('description', null);
  });

  it('keeps the list read free of any description', async () => {
    world.description = 'The requirement text that must not ride the list.';
    world.rows = [row];
    const out = await issuesRead(room, { project: 'sid-growth' });
    if (!out.ok) throw new Error('read refused');
    expect(JSON.stringify(out.value)).not.toContain('requirement text that must not ride the list');
    expect((out.value as { issues: Record<string, unknown>[] }).issues[0]).not.toHaveProperty(
      'description',
    );
  });
});

describe("a room's read of an ecosystem peer's issue is the list alone (ISS-1786)", () => {
  it("reads the peer's issue by key as key, title and status, with no description of its team's", async () => {
    world.peer = true;
    world.description = 'The peer team internal design that must not reach this room.';
    const { issues } = await readOne();
    expect(issues[0]).toMatchObject({ key: 'ISS-103', title: 'Sign-in page', status: 'open' });
    expect(issues[0]).not.toHaveProperty('description');
    expect(JSON.stringify(issues)).not.toContain('internal design');
  });
});

describe("a room's issue read names who holds the issue (ISS-1733)", () => {
  it('carries the assignee by name, and null for an unassigned issue', async () => {
    world.rows = [
      { ...row, assigneeId: 'u1' },
      { ...row, id: 'i2', issSeq: 104 },
    ];
    const out = await issuesRead(room, { project: 'sid-growth' });
    if (!out.ok) throw new Error('read refused');
    const issues = (out.value as { issues: Record<string, unknown>[] }).issues;
    expect(issues[0]?.assignee).toBe('Jarvis');
    expect(issues[1]?.assignee).toBeNull();
  });

  it("a peer project's list carries no assignee, its team's internal", async () => {
    world.peer = true;
    world.rows = [{ ...row, assigneeId: 'u1' }];
    const out = await issuesRead(room, { project: 'sid-growth' });
    if (!out.ok) throw new Error('read refused');
    const issues = (out.value as { issues: Record<string, unknown>[] }).issues;
    expect('assignee' in (issues[0] ?? {})).toBe(false);
  });
});
