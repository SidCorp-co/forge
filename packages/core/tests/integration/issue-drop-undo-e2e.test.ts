/**
 * ISS-2314 (REQ-154): a drop made by mistake is undone within 7 days of the latest drop, with a
 * reason, and the same issue leaves `dropped` with its key, history and edges. Every entry point
 * gets one eligibility answer: the undo door and the transition door both reach
 * `drop-undo.ts:dropUndoVerdict`, and the `drop_undone` guard asks it again under the row lock.
 *
 * @direct-test-of packages/core/src/issues/drop-undo.ts
 * @direct-test-of packages/core/src/issues/undo-routes.ts
 * @direct-test-of packages/core/src/issues/apply-transition.ts
 * @direct-test-of packages/core/src/issues/transition-guards.ts
 * @direct-test-of packages/core/src/issues/record-events/kernel-records.ts
 * @direct-test-of packages/contracts/src/issue-machine.ts
 */

import { DROP_UNDO_WINDOW_MS } from '@forge/contracts/issue-machine';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { dropUndoVerdict } from '../../src/issues/drop-undo.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';

let projectId: string;
let adminToken: string;
let memberToken: string;
let viewerToken: string;
let ownerId: string;
let memberId: string;
let seq = 0;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await settleOutbox();
  await truncateAll();
  seq = 0;
  const owner = await createTestUser({ verified: true });
  const member = await createTestUser({ verified: true });
  const viewer = await createTestUser({ verified: true });
  projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(projectId, member.id, 'member');
  await addProjectMember(projectId, viewer.id, 'viewer');
  adminToken = await userToken(owner.id);
  memberToken = await userToken(member.id);
  viewerToken = await userToken(viewer.id);
  ownerId = owner.id;
  memberId = member.id;
});

async function issueAt(status: string, mergedAt: Date | null = null): Promise<string> {
  seq += 1;
  const { id } = await createTestIssue(projectId, ownerId, seq, {
    status: 'open',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    mergedAt,
  });
  if (status !== 'open') await seedIssueStatus(id, status);
  return id;
}

const move = (token: string, id: string, body: unknown) =>
  api(token, 'POST', `/api/issues/${id}/transition`, body);
const undo = (token: string, id: string, body: unknown) =>
  api(token, 'POST', `/api/issues/${id}/undo`, body);

async function drop(id: string): Promise<void> {
  const res = await move(adminToken, id, { toStatus: 'dropped', reason: 'a duplicate, I thought' });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
}

async function stored(id: string) {
  const [row] = await rows<{ status: string; iss_seq: number; project_id: string }>(
    sql`SELECT status, iss_seq, project_id FROM issues WHERE id = ${id}`,
  );
  return row;
}

async function moves(id: string) {
  return rows<{
    from_status: string | null;
    to_status: string;
    reason: string | null;
    actor_id: string | null;
    created_at: Date;
  }>(
    sql`SELECT from_status, to_status, reason, actor_id, created_at FROM kernel_transitions
        WHERE entity = 'issue' AND entity_id = ${id} ORDER BY created_at, id`,
  );
}

async function liveEdges(id: string) {
  return rows<{ from_issue_id: string; to_issue_id: string; kind: string }>(
    sql`SELECT from_issue_id, to_issue_id, kind FROM issue_dependencies
        WHERE (from_issue_id = ${id} OR to_issue_id = ${id})
          AND (valid_until IS NULL OR valid_until > now())
        ORDER BY from_issue_id, to_issue_id, kind`,
  );
}

async function ageDrop(id: string, ms: number): Promise<void> {
  const shift = `${ms} milliseconds`;
  await rows(sql`
    WITH d AS (SELECT id, created_at FROM kernel_transitions
               WHERE entity = 'issue' AND entity_id = ${id} AND to_status = 'dropped'
               ORDER BY created_at DESC LIMIT 1),
    e AS (UPDATE issue_dependencies SET valid_until = valid_until - ${shift}::interval
          WHERE from_issue_id = ${id} AND valid_until = (SELECT created_at FROM d) RETURNING 1)
    UPDATE kernel_transitions SET created_at = created_at - ${shift}::interval
    WHERE id = (SELECT id FROM d)`);
}

const codeOf = (res: { body: unknown }) => JSON.stringify(res.body);

describe('an undo inside the window returns the same issue', () => {
  it('leaves dropped for the status it was dropped from, same key, no new issue (c1)', async () => {
    const id = await issueAt('open');
    await drop(id);
    const before = await stored(id);
    const [before_] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM issues WHERE project_id = ${projectId}`,
    );
    const res = await undo(memberToken, id, { act: 'drop', reason: 'dropped the wrong issue' });
    expect(res.status, codeOf(res)).toBe(200);
    expect((res.body as { status: string }).status).toBe('open');
    const after = await stored(id);
    expect(after?.status).toBe('open');
    expect(after?.iss_seq).toBe(before?.iss_seq);
    const [now_] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM issues WHERE project_id = ${projectId}`,
    );
    expect(now_?.n).toBe(before_?.n);
  });

  it('keeps every earlier history entry, the drop included, and records who, when and why (c2, c7)', async () => {
    const id = await issueAt('open');
    await move(adminToken, id, { toStatus: 'on_hold', reason: 'waiting on a vendor' });
    await move(adminToken, id, { toStatus: 'open' });
    await drop(id);
    const prior = await moves(id);
    const asked = Date.now();
    await undo(memberToken, id, { act: 'drop', reason: 'dropped the wrong issue' });
    const now = await moves(id);
    expect(now.slice(0, prior.length)).toEqual(prior);
    expect(prior.map((m) => m.to_status)).toEqual(['on_hold', 'open', 'dropped']);
    const last = now.at(-1);
    expect(now).toHaveLength(prior.length + 1);
    expect(last).toMatchObject({
      from_status: 'dropped',
      to_status: 'open',
      reason: 'dropped the wrong issue',
      actor_id: memberId,
    });
    expect(new Date(last?.created_at ?? 0).getTime()).toBeGreaterThanOrEqual(asked - 1000);

    await settleOutbox();
    const feed = await api(memberToken, 'GET', `/api/issues/${id}/activity?limit=200`);
    const items = (
      feed.body as {
        items: { action: string; actorId: string; payload: Record<string, unknown> }[];
      }
    ).items.filter((i) => i.action === 'issue.statusChanged');
    expect(items.map((i) => `${i.payload.from}>${i.payload.to}`)).toEqual(
      expect.arrayContaining(['open>dropped', 'dropped>open']),
    );
    const undone = items.find((i) => i.payload.from === 'dropped');
    expect(undone?.actorId).toBe(memberId);
    expect(undone?.payload.reason).toBe('dropped the wrong issue');
    const notes = await rows<{ body: string }>(
      sql`SELECT body FROM comments WHERE issue_id = ${id} AND body LIKE 'The drop was undone%'`,
    );
    expect(notes[0]?.body).toContain('Reason: dropped the wrong issue');
  });

  it('the issue read offers the undo only while core would allow it', async () => {
    const id = await issueAt('open');
    const offered = async () => {
      const res = await api(memberToken, 'GET', `/api/issues/${id}`);
      return (res.body as { dropUndoable: boolean }).dropUndoable;
    };
    expect(await offered()).toBe(false);
    await drop(id);
    expect(await offered()).toBe(true);
    await ageDrop(id, DROP_UNDO_WINDOW_MS);
    expect(await offered()).toBe(false);
  });

  it('keeps incoming and outgoing edges by type, direction and linked issue, none lost or doubled (c3)', async () => {
    const id = await issueAt('open');
    const [b, c, d] = [await issueAt('open'), await issueAt('open'), await issueAt('open')];
    await rows(sql`INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind) VALUES
      (${projectId}, ${id}, ${b}, 'blocks'),
      (${projectId}, ${id}, ${c}, 'relates'),
      (${projectId}, ${d}, ${id}, 'blocks')`);
    const before = await liveEdges(id);
    await drop(id);
    expect(await liveEdges(id)).toHaveLength(before.length - 1);
    const res = await undo(memberToken, id, { act: 'drop', reason: 'it still blocks issue b' });
    expect(res.status, codeOf(res)).toBe(200);
    expect(await liveEdges(id)).toEqual(before);
    const [now_] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM issue_dependencies WHERE from_issue_id = ${id} OR to_issue_id = ${id}`,
    );
    expect(now_?.n).toBe(3);
  });
});

describe('an undo the rules do not admit is refused by name, the issue left dropped', () => {
  it.each([
    ['no reason', {}],
    ['a blank reason', { reason: '   ' }],
  ])('%s: TRANSITION_REASON_REQUIRED (c4)', async (_, body) => {
    const id = await issueAt('open');
    await drop(id);
    const count = (await moves(id)).length;
    const res = await undo(memberToken, id, { act: 'drop', ...body });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(codeOf(res)).toContain('TRANSITION_REASON_REQUIRED');
    expect(codeOf(res)).toContain('a reason is required');
    expect((await stored(id))?.status).toBe('dropped');
    expect(await moves(id)).toHaveLength(count);
  });

  it('past the window: UNDO_WINDOW_EXPIRED, history and edges intact (c5)', async () => {
    const id = await issueAt('open');
    const b = await issueAt('open');
    const c = await issueAt('open');
    await rows(sql`INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind) VALUES
      (${projectId}, ${id}, ${b}, 'blocks'), (${projectId}, ${c}, ${id}, 'blocks')`);
    await drop(id);
    await ageDrop(id, DROP_UNDO_WINDOW_MS + 1000);
    const history = await moves(id);
    const edges = await liveEdges(id);
    const res = await undo(memberToken, id, { act: 'drop', reason: 'too late, but please' });
    expect(codeOf(res)).toContain('UNDO_WINDOW_EXPIRED');
    expect(codeOf(res)).toContain('window closed');
    expect((await stored(id))?.status).toBe('dropped');
    expect(await moves(id)).toEqual(history);
    expect(await liveEdges(id)).toEqual(edges);
  });

  it('the window closes at exactly 7 days after the latest drop, open one millisecond before (c5)', async () => {
    const id = await issueAt('open');
    await drop(id);
    const [drop0] = (await moves(id)).filter((m) => m.to_status === 'dropped');
    const at = new Date(drop0?.created_at ?? 0).getTime();
    const issue = { id, status: 'dropped' as const };
    const atCutoff = await dropUndoVerdict(db, issue, 'why', {
      now: new Date(at + DROP_UNDO_WINDOW_MS),
    });
    expect('fault' in atCutoff && atCutoff.fault.code).toBe('UNDO_WINDOW_EXPIRED');
    const before = await dropUndoVerdict(db, issue, 'why', {
      now: new Date(at + DROP_UNDO_WINDOW_MS - 1),
    });
    expect('fault' in before).toBe(false);
  });

  it('the window runs from the latest drop, not the first', async () => {
    const id = await issueAt('open');
    await drop(id);
    const first = await undo(memberToken, id, { act: 'drop', reason: 'first undo' });
    expect(first.status, codeOf(first)).toBe(200);
    await ageDrop(id, DROP_UNDO_WINDOW_MS + 1000);
    await drop(id);
    const again = await undo(memberToken, id, { act: 'drop', reason: 'second undo' });
    expect(again.status, codeOf(again)).toBe(200);
  });

  it('an issue that is not dropped: UNDO_NOT_APPLICABLE, status kept, no entry written (c6)', async () => {
    const id = await issueAt('open');
    const res = await undo(memberToken, id, { act: 'drop', reason: 'it is not dropped' });
    expect(codeOf(res)).toContain('UNDO_NOT_APPLICABLE');
    expect((await stored(id))?.status).toBe('open');
    expect(await moves(id)).toHaveLength(0);
  });

  it('a caller who may not drop may not undo one', async () => {
    const id = await issueAt('open');
    await drop(id);
    const res = await undo(viewerToken, id, { act: 'drop', reason: 'a viewer tries' });
    expect(res.status).toBe(403);
    expect((await stored(id))?.status).toBe('dropped');
  });
});

describe('every entry point gets the same eligibility answer (c8)', () => {
  it('the transition door refuses a missing reason and an expired window by the same names', async () => {
    const id = await issueAt('open');
    await drop(id);
    const noReason = await move(memberToken, id, { toStatus: 'open' });
    expect(codeOf(noReason)).toContain('TRANSITION_REASON_REQUIRED');
    await ageDrop(id, DROP_UNDO_WINDOW_MS + 1000);
    const late = await move(memberToken, id, { toStatus: 'open', reason: 'late' });
    expect(codeOf(late)).toContain('UNDO_WINDOW_EXPIRED');
    expect((await stored(id))?.status).toBe('dropped');
  });

  it('the transition door names the one status the undo returns to, and makes it', async () => {
    const id = await issueAt('open');
    await drop(id);
    const wrong = await move(memberToken, id, { toStatus: 'reopen', reason: 'wrong target' });
    expect(codeOf(wrong)).toContain('ILLEGAL_TRANSITION');
    expect(codeOf(wrong)).toContain('"expected":"open"');
    const right = await move(memberToken, id, { toStatus: 'open', reason: 'dropped by mistake' });
    expect(right.status, codeOf(right)).toBeLessThan(300);
    expect((await stored(id))?.status).toBe('open');
  });

  it('the one writer every surface and lane calls holds the window', async () => {
    const { transitionIssueStatus } = await import('../../src/issues/apply-transition.js');
    const id = await issueAt('open');
    await drop(id);
    await ageDrop(id, DROP_UNDO_WINDOW_MS + 1000);
    const row = { id, projectId, status: 'dropped' as const, reopenCount: 0 };
    await expect(
      transitionIssueStatus(
        row,
        'open',
        { type: 'user', id: memberId, agency: 'human' },
        { transitionReason: 'lane' },
      ),
    ).rejects.toThrow(/UNDO_WINDOW_EXPIRED/);
  });
});

describe('where the undo returns an issue it cannot put back as it was', () => {
  it('an issue dropped from in_progress returns to on_hold for review', async () => {
    const id = await issueAt('in_progress');
    await drop(id);
    const res = await undo(memberToken, id, { act: 'drop', reason: 'the run was still useful' });
    expect(res.status, codeOf(res)).toBe(200);
    expect((await stored(id))?.status).toBe('on_hold');
  });

  it('an issue dropped from awaiting_release with no merge recorded returns to on_hold', async () => {
    const id = await issueAt('awaiting_release');
    await drop(id);
    await undo(memberToken, id, { act: 'drop', reason: 'back it goes' });
    expect((await stored(id))?.status).toBe('on_hold');
  });

  it('an issue dropped from a park returns to on_hold, and its lift goes where the park left', async () => {
    const id = await issueAt('open');
    await move(adminToken, id, { toStatus: 'on_hold', reason: 'paused' });
    await drop(id);
    const res = await undo(memberToken, id, { act: 'drop', reason: 'it was only paused' });
    expect(res.status, codeOf(res)).toBe(200);
    expect((await stored(id))?.status).toBe('on_hold');
    const [work] = await rows<{ left_status: string | null }>(
      sql`SELECT left_status FROM issue_work_state WHERE issue_id = ${id}`,
    );
    expect(work?.left_status).toBe('open');
    const lift = await move(adminToken, id, { toStatus: 'open' });
    expect(lift.status, codeOf(lift)).toBeLessThan(300);
  });
});

describe('a restore that is not a new reopen', () => {
  it.each(['draft', 'reopen', 'approved'])(
    'dropped from %s, the issue returns there',
    async (from) => {
      const id = await issueAt(from);
      await drop(id);
      const res = await undo(memberToken, id, { act: 'drop', reason: 'dropped by mistake' });
      expect(res.status, codeOf(res)).toBe(200);
      expect((res.body as { status: string }).status).toBe(from);
      expect((res.body as { reopenCount: number }).reopenCount).toBe(0);
    },
  );

  it('dropped from awaiting_release with its merge recorded, it returns there, the mark kept', async () => {
    const id = await issueAt('awaiting_release', new Date('2026-12-02T00:00:00Z'));
    await drop(id);
    const res = await undo(memberToken, id, { act: 'drop', reason: 'it still ships' });
    expect(res.status, codeOf(res)).toBe(200);
    expect((await stored(id))?.status).toBe('awaiting_release');
    const [row] = await rows<{ merged: boolean }>(
      sql`SELECT merged_at IS NOT NULL AS merged FROM issues WHERE id = ${id}`,
    );
    expect(row?.merged).toBe(true);
  });

  it('an expired edge that would now close a loop: UNDO_EDGE_CYCLE, nothing restored (c3)', async () => {
    const id = await issueAt('open');
    const b = await issueAt('open');
    await rows(sql`INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind)
      VALUES (${projectId}, ${id}, ${b}, 'blocks')`);
    await drop(id);
    await rows(sql`INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind)
      VALUES (${projectId}, ${b}, ${id}, 'blocks')`);
    const res = await undo(memberToken, id, { act: 'drop', reason: 'dropped by mistake' });
    expect(codeOf(res)).toContain('UNDO_EDGE_CYCLE');
    expect((await stored(id))?.status).toBe('dropped');
    expect(await liveEdges(id)).toHaveLength(1);
  });
});

describe('the Issues table and its counts agree after an undo (c9)', () => {
  it('the issue leaves the Dropped bucket and is counted and listed at its restored status', async () => {
    const id = await issueAt('open');
    await issueAt('open');
    await drop(id);
    const search = async (qs: string) =>
      (
        await api(
          adminToken,
          'GET',
          `/api/projects/${projectId}/issues/search?withBuckets=1&limit=200&${qs}`,
        )
      ).body as { items: { id: string }[]; buckets: { byStatus: Record<string, number> } };
    expect((await search('status=dropped')).items.map((i) => i.id)).toEqual([id]);
    await undo(memberToken, id, { act: 'drop', reason: 'dropped by mistake' });
    const dropped = await search('status=dropped');
    expect(dropped.items).toHaveLength(0);
    expect(dropped.buckets.byStatus.dropped ?? 0).toBe(0);
    const open = await search('status=open');
    expect(open.items.map((i) => i.id)).toContain(id);
    expect(open.buckets.byStatus.open).toBe(open.items.length);
    expect((await search('')).buckets.byStatus.open).toBe(2);
  });
});
