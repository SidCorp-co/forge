// @direct-test-of packages/core/src/client-door/routes.ts
// @direct-test-of packages/core/src/client-door/read.ts
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, type Body, userToken } from '../helpers/api.js';
import { createTestFeedback, createTestUser, rows } from '../helpers/factories.js';
import {
  ago,
  issue,
  landHistory,
  MINUTE,
  servingMaster,
  shipRelease,
  type World,
  world,
} from '../helpers/forecast-world.js';
import { seedProductionDeployTrigger } from '../helpers/release-world.js';

// A client seat (REQ-123 BC-2, BC-3): its page, the doors it opens, and every other door shut to it.

describe('a client seat', () => {
  let w: World;
  let other: World;
  let slug = '';
  let otherSlug = '';
  let seat = { id: '', email: '', token: '' };
  let carrier = { id: '', key: '' };

  const slugOf = async (projectId: string) =>
    (await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${projectId}`))[0]
      ?.slug ?? '';
  const home = () => api(seat.token, 'GET', `/api/client/projects/${slug}`);
  const recordDate = async (): Promise<string> => {
    const res = await api(w.token, 'GET', `/api/projects/${w.projectId}/forecast/feedback`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const line = (res.body.items as Body[]).find((f) => f.key === 'FB-1') as Body;
    const d = line.delivery as Body;
    return ((d.inHands ?? d.landing) as Body).p50At as string;
  };

  beforeAll(async () => {
    w = await world();
    other = await world();
    slug = await slugOf(w.projectId);
    otherSlug = await slugOf(other.projectId);
    await servingMaster(w);
    await seedProductionDeployTrigger(w.projectId, w.userId, 'on-land');
    for (const h of await landHistory(w, 20)) {
      await shipRelease(w, [h.id], new Date(h.mergedAt.getTime() + 30 * MINUTE));
    }
    const made = await createTestUser({ verified: true });
    const [u] = await rows<{ email: string }>(sql`SELECT email FROM users WHERE id = ${made.id}`);
    seat = { id: made.id, email: u?.email ?? '', token: await userToken(made.id) };
    const granted = await api(w.token, 'POST', `/api/projects/${w.projectId}/client-seats`, {
      email: seat.email,
    });
    expect(granted.status, JSON.stringify(granted.body)).toBe(201);
    carrier = await issue(w, { status: 'open', createdAt: ago(1) });
    await createTestFeedback(w.projectId, seat.id, 1, [carrier.id]);
    await db.execute(
      sql`UPDATE feedback SET title = 'Export stops halfway (ISS-44, 3f9ab12cd)' WHERE project_id = ${w.projectId} AND fb_seq = 1`,
    );
    // somebody else's report, which the seat never reads
    await createTestFeedback(w.projectId, w.userId, 2);
  }, 180_000);

  it('lands on its project with the three blocks and only its own requests, in plain words', async () => {
    expect((await api(seat.token, 'GET', '/api/client/projects')).body.projects).toEqual([
      expect.objectContaining({ slug }),
    ]);
    const res = await home();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['news', 'project', 'requests', 'waiting']);
    const requests = res.body.requests as Body[];
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ title: 'Export stops halfway', status: 'received' });
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(
      /ISS-|FB-\d|3f9ab12cd|awaiting_release|in_progress:|sessions?|agents?/i,
    );
  });

  it('shows the date the delivery record holds, and follows it when it moves', async () => {
    const first = ((await home()).body.requests as Body[])[0] as Body;
    expect(first.expectedAt).toBe(await recordDate());
    for (let i = 0; i < 12; i++)
      await issue(w, { status: 'open', priority: 'critical', createdAt: ago(2) });
    const moved = ((await home()).body.requests as Body[])[0] as Body;
    expect(moved.expectedAt).toBe(await recordDate());
    expect(moved.expectedAt).not.toBe(first.expectedAt);
  });

  it('is shut, by name, out of every technical door and every other project', async () => {
    for (const path of [
      `/api/projects/${w.projectId}/issues`,
      `/api/projects/${w.projectId}/feedback`,
      `/api/projects/${w.projectId}/requirements`,
      `/api/projects/${w.projectId}/runs/standing`,
      `/api/issues/${carrier.id}`,
      `/api/projects/${w.projectId}/members`,
      `/api/projects/${w.projectId}/client-seats`,
    ]) {
      const res = await api(seat.token, 'GET', path);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBeGreaterThanOrEqual(403);
    }
    expect((await api(seat.token, 'GET', '/api/projects')).body).toEqual([]);
    const elsewhere = await api(seat.token, 'GET', `/api/client/projects/${otherSlug}`);
    expect(elsewhere.status).toBe(403);
    expect(elsewhere.body.code).toBe('CLIENT_SEAT_REQUIRED');
  });

  it('lets the person answer what they are asked and say their request works or not', async () => {
    // a clarification is asked before an item is routed
    await createTestFeedback(w.projectId, seat.id, 4);
    const asked = await api(
      w.token,
      'POST',
      `/api/projects/${w.projectId}/feedback/FB-4/clarification`,
      {
        prompt: 'Does it stop on every export or only large ones?',
        needed: 'Which exports stop',
        recommended: 'Only large ones',
      },
    );
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const question = (((await home()).body.waiting as Body).questions as Body[])[0] as Body;
    expect(question).toMatchObject({ request: 'feedback 4' });
    const answered = await api(
      seat.token,
      'POST',
      `/api/client/projects/${slug}/questions/${question.id}/answer`,
      { round: question.round, text: 'Only large ones' },
    );
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect((answered.body.waiting as Body).questions).toEqual([]);

    const shipped = await issue(w, { status: 'closed', createdAt: ago(5), mergedAt: ago(1) });
    await shipRelease(w, [shipped.id], new Date());
    await createTestFeedback(w.projectId, seat.id, 3, [shipped.id]);
    const test = (((await home()).body.waiting as Body).tests as Body[])[0] as Body;
    expect(test).toMatchObject({ title: 'feedback 3' });
    const verdict = `/api/client/projects/${slug}/requests/${test.id}/verdict`;
    const settled = await api(seat.token, 'POST', verdict, { verdict: 'works' });
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect((settled.body.waiting as Body).tests).toEqual([]);
    const theirs = await rows<{ id: string }>(
      sql`SELECT id FROM feedback WHERE project_id = ${w.projectId} AND fb_seq = 2`,
    );
    const another = await api(
      seat.token,
      'POST',
      `/api/client/projects/${slug}/requests/${theirs[0]?.id}/verdict`,
      { verdict: 'works' },
    );
    expect(another.body.code).toBe('CLIENT_SEAT_ITEM_UNKNOWN');
  });

  it('is not granted to a member, and is gone once taken back', async () => {
    const own = await rows<{ email: string }>(sql`SELECT email FROM users WHERE id = ${w.userId}`);
    const refused = await api(w.token, 'POST', `/api/projects/${w.projectId}/client-seats`, {
      email: own[0]?.email,
    });
    expect(refused.body.code).toBe('CLIENT_SEAT_IS_MEMBER');
    const gone = await api(
      w.token,
      'DELETE',
      `/api/projects/${w.projectId}/client-seats/${seat.id}`,
    );
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect((await home()).body.code).toBe('CLIENT_SEAT_REQUIRED');
  });
});
