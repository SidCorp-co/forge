/**
 * REQ-130 BC-1, BC-2, BC-3: unblocked work that sat 12 hours is flagged stale on its project with the
 * hours and its holder; a block, an owed answer, a comment or a move keeps it out; at 24 hours the
 * owner is told one line per issue, once per silence.
 *
 * @direct-test-of packages/core/src/issues/stale.ts
 * @direct-test-of packages/core/src/stale-owner-sweep.ts
 * @direct-test-of packages/core/src/masters/owed-stale.ts
 * @direct-test-of packages/core/src/issues/park-answer-landed.ts
 * @direct-test-of packages/core/src/masters/owed-parks.ts
 * @direct-test-of packages/core/src/questions/comment-answer.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let projectId = '';
let ownerId = '';
let token = '';
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function stale(): Promise<Doc[]> {
  const res = await api(token, 'GET', `/api/projects/${projectId}/issues/stale`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.items as Doc[];
}

describe('stale unblocked work', () => {
  it('flags silence over 12 hours with its hours and holder, and only that', async () => {
    const quiet = await createTestIssue(projectId, ownerId, 1, {
      status: 'in_progress',
      createdAt: hoursAgo(13),
    });
    await createTestIssue(projectId, ownerId, 2, { status: 'open', createdAt: hoursAgo(11) });
    const blocker = await createTestIssue(projectId, ownerId, 3, {
      status: 'in_progress',
      createdAt: hoursAgo(1),
    });
    const blocked = await createTestIssue(projectId, ownerId, 4, {
      status: 'open',
      createdAt: hoursAgo(30),
    });
    await db.execute(sql`
      INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind)
      VALUES (${projectId}, ${blocker.id}, ${blocked.id}, 'blocks')`);
    const owed = await createTestIssue(projectId, ownerId, 5, {
      status: 'needs_info',
      createdAt: hoursAgo(30),
      waitingKind: 'needs_answer',
    });
    await db.execute(sql`
      INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, steps)
      VALUES (${randomUUID()}, ${projectId}, ${owed.id}, 'open', 'human', '[]'::jsonb)`);

    const items = await stale();
    expect(items.map((i) => i.key)).toEqual([quiet.key]);
    expect(items[0]).toMatchObject({
      status: 'in_progress',
      hours: 13,
      stage: 'master',
      holder: { kind: 'master' },
    });
  });

  it('a comment does not restart the clock; a status move does (REQ-130 BC-1)', async () => {
    const [row] = (await db.execute(
      sql`SELECT id FROM issues WHERE project_id = ${projectId} AND iss_seq = 1`,
    )) as unknown as { id: string }[];
    await db.execute(sql`
      INSERT INTO comments (issue_id, author_id, body) VALUES (${row?.id}, ${ownerId}, 'nothing blocks it, no run owed')`);
    expect((await stale()).map((i) => i.key)).toContain('ISS-1');
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source)
      VALUES ('issue', ${row?.id}, 'open', 'in_progress', 'user', 'agent', 'test')`);
    expect((await stale()).map((i) => i.key)).not.toContain('ISS-1');
    await db.execute(
      sql`DELETE FROM kernel_transitions WHERE entity_id = ${row?.id} AND source = 'test'`,
    );
    await db.execute(
      sql`UPDATE issues SET created_at = ${hoursAgo(26).toISOString()} WHERE id = ${row?.id}`,
    );
  });

  it('tells the owner one digest line per issue at 24 hours, once per silence', async () => {
    const { tellStaleIssues } = await import('../../src/stale-owner-sweep.js');
    expect((await stale())[0]).toMatchObject({ key: 'ISS-1', hours: 26, stage: 'owner' });
    expect(await tellStaleIssues()).toBe(1);
    await tellStaleIssues();
    const told = (await db.execute(sql`
      SELECT count(*)::int AS n FROM notifications
       WHERE project_id = ${projectId} AND dedupe_key LIKE 'stale-issue:%'`)) as unknown as {
      n: number;
    }[];
    expect(told[0]?.n).toBe(1);
    const [bell] = (await db.execute(sql`
      SELECT body FROM notifications
       WHERE project_id = ${projectId} AND dedupe_key LIKE 'stale-issue:%'`)) as unknown as {
      body: string;
    }[];
    // ISS-2139 c8: no live master runs this project's queue, so it is the owner's: ONE line with the
    // count and the oldest age, no link and no list (the master-held digest shape is the next describe's)
    expect(bell?.body).toMatch(/^1 việc chưa ai nhận; cũ nhất — .+: 26 giờ$/); // i18n-allow: Vietnamese line
    expect(bell?.body).not.toMatch(/\/issues\/|ISS-\d/);
  });
});

describe('the digest after its day (ISS-2072 c4)', () => {
  it('posts nothing for the same set, and one with what a finished wave closed and dispatched', async () => {
    const { tellStaleIssues } = await import('../../src/stale-owner-sweep.js');
    // a live master runs the queue now (ISS-2139 c8: without one the digest is the owner's one line, which
    // carries no wave head), so the digest is the master-held list that c4's head is part of
    const runId = randomUUID();
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status) VALUES (${runId}, ${projectId}, 'interactive', 'running')`);
    await db.execute(sql`
      INSERT INTO agent_sessions (id, project_id, user_id, pipeline_run_id, kind, status, last_heartbeat_at)
      VALUES (${randomUUID()}, ${projectId}, ${ownerId}, ${runId}, 'master', 'running', now())`);
    const bodies = async () =>
      (
        (await db.execute(sql`
          SELECT body FROM notifications WHERE project_id = ${projectId} AND dedupe_key LIKE 'stale-issue:%'
           ORDER BY created_at`)) as unknown as { body: string }[]
      ).map((r) => r.body);
    await db.execute(sql`UPDATE notifications SET created_at = now() - interval '25 hours'
      WHERE project_id = ${projectId} AND dedupe_key LIKE 'stale-issue:%'`);
    await db.execute(sql`UPDATE issues SET created_at = now() - interval '80 hours'
      WHERE project_id = ${projectId} AND iss_seq = 1`);
    await db.execute(sql`UPDATE comments SET created_at = now() - interval '70 hours'
      WHERE issue_id IN (SELECT id FROM issues WHERE project_id = ${projectId} AND iss_seq = 1)`);
    await tellStaleIssues();
    expect(await bodies()).toHaveLength(1);

    for (const to of ['in_progress', 'closed']) {
      const done = await createTestIssue(projectId, ownerId, to === 'closed' ? 61 : 60, {
        status: 'closed',
        createdAt: hoursAgo(1),
        mergedAt: hoursAgo(1),
      });
      await db.execute(sql`
        INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source)
        VALUES ('issue', ${done.id}, 'open', ${to}, 'user', 'agent', 'test')`);
    }
    await tellStaleIssues();
    const all = await bodies();
    expect(all).toHaveLength(2);
    expect(all[1]).toMatch(/^Since the last digest on \d{4}-\d{2}-\d{2}: 1 closed, 1 dispatched/);
  });
});

describe('a park over an answer already given', () => {
  it('names the park once a comment lands after the park, never for its own reason', async () => {
    const { parksAnsweredByComment } = await import('../../src/issues/park-answer-landed.js');
    const { parkAnswersLine } = await import('../../src/masters/owed-parks.js');
    const parked = await createTestIssue(projectId, ownerId, 20, {
      status: 'needs_info',
      createdAt: hoursAgo(5),
      waitingKind: 'needs_answer',
    });
    const questionId = randomUUID();
    await db.execute(sql`
      INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, steps)
      VALUES (${questionId}, ${projectId}, ${parked.id}, 'open', 'human', '[]'::jsonb)`);
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
      VALUES ('issue', ${parked.id}, 'in_progress', 'needs_info', 'user', 'agent', 'test', ${hoursAgo(4).toISOString()})`);
    const reason = new Date(hoursAgo(4).getTime() + 2_000).toISOString();
    await db.execute(sql`
      INSERT INTO comments (issue_id, author_id, body, created_at)
      VALUES (${parked.id}, ${ownerId}, 'why it parked', ${reason})`);
    expect(await parksAnsweredByComment(projectId)).toEqual([]);

    await db.execute(sql`
      INSERT INTO comments (issue_id, author_id, body, created_at)
      VALUES (${parked.id}, ${ownerId}, 'the owner ruled: yes', ${hoursAgo(1).toISOString()})`);
    const owed = await parksAnsweredByComment(projectId);
    expect(owed).toHaveLength(1);
    expect(owed[0]).toMatchObject({ key: 'ISS-20', questionIds: [questionId], comments: 1 });
    expect(parkAnswersLine(owed)).toContain(`questions/<id>/answer`);
  });
});

describe('a park answered in a comment (REQ-130 BC-3)', () => {
  const park = async (seq: number, askedOf: string | null) => {
    const issue = await createTestIssue(projectId, ownerId, seq, {
      status: 'needs_info',
      createdAt: hoursAgo(5),
      waitingKind: 'needs_answer',
    });
    const step = JSON.stringify([
      {
        round: 1,
        prompt: 'which role?',
        askedAt: hoursAgo(4).toISOString(),
        answerShape: 'free_text',
        needed: 'a role',
      },
    ]);
    const parkedAt = hoursAgo(4).toISOString();
    const [q] = (await db.execute(sql`
      INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, asked_of_user_id, steps, created_at)
      VALUES (${randomUUID()}, ${projectId}, ${issue.id}, 'open', 'human', ${askedOf}, ${step}::jsonb, ${parkedAt})
      RETURNING id`)) as unknown as { id: string }[];
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
      VALUES ('issue', ${issue.id}, 'in_progress', 'needs_info', 'user', 'agent', 'test', ${parkedAt})`);
    return { issue, questionId: q?.id ?? '' };
  };
  const say = async (
    issueId: string,
    authorId: string,
    body: string,
    intent = 'note',
    decision: unknown = null,
  ) => {
    const [c] = (await db.execute(sql`
      INSERT INTO comments (issue_id, author_id, body, intent, decision, created_at)
      VALUES (${issueId}, ${authorId}, ${body}, ${intent}, ${decision === null ? null : JSON.stringify(decision)}::jsonb, ${hoursAgo(1).toISOString()})
      RETURNING id`)) as unknown as { id: string }[];
    return c?.id ?? '';
  };
  const statusOf = async (questionId: string) =>
    (
      (await db.execute(
        sql`SELECT status FROM agent_questions WHERE id = ${questionId}`,
      )) as unknown as { status: string }[]
    )[0]?.status;

  it('answers the question when the person it is asked of comments, and not when somebody else does', async () => {
    const { answerParkFromComment } = await import('../../src/questions/index.js');
    const { issue, questionId } = await park(70, ownerId);
    const other = await createTestUser({ verified: true });
    const stranger = await say(issue.id, other.id, 'looks fine to me');
    expect(
      await answerParkFromComment({
        projectId,
        issueId: issue.id,
        commentId: stranger,
        authored: 'human',
      }),
    ).toEqual([]);
    expect(await statusOf(questionId)).toBe('open');
    const owed = await say(issue.id, ownerId, 'use the viewer role');
    expect(
      await answerParkFromComment({
        projectId,
        issueId: issue.id,
        commentId: owed,
        authored: 'human',
      }),
    ).toEqual([questionId]);
    expect(await statusOf(questionId)).toBe('answered');
  });

  it("answers it when an agent relays the owner's ruling as a decision citing his authority", async () => {
    const { answerParkFromComment } = await import('../../src/questions/index.js');
    const { issue, questionId } = await park(71, null);
    const agent = await createTestUser({ kind: 'agent' });
    const plain = await say(issue.id, agent.id, 'the owner said yes in the room');
    expect(
      await answerParkFromComment({
        projectId,
        issueId: issue.id,
        commentId: plain,
        authored: 'agent',
      }),
    ).toEqual([]);
    const ruled = await say(issue.id, agent.id, 'relaying', 'decision', {
      decision: 'use the viewer role',
      reason: 'room ruling',
      authority: 'the owner, in the room',
    });
    expect(
      await answerParkFromComment({
        projectId,
        issueId: issue.id,
        commentId: ruled,
        authored: 'agent',
      }),
    ).toEqual([questionId]);
    expect(await statusOf(questionId)).toBe('answered');
  });
});

describe('a decision that waits on a person until its revisit date (ISS-1863, FB-1164)', () => {
  const decide = async (issueId: string, until: string, ageHours = 2) =>
    db.execute(sql`
      INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
      VALUES (${issueId}, 'user', ${ownerId}, 'agent', 'record.decision',
              ${JSON.stringify({
                contract: 1,
                fields: [
                  { key: 'decision', value: 'wait for the owner' },
                  { key: 'why', value: 'the owner decides on the production role' },
                  { key: 'until', value: until },
                ],
              })}::jsonb, ${hoursAgo(ageHours).toISOString()})`);

  it('is not counted stale before its date, and is again once the date has passed', async () => {
    const waiting = await createTestIssue(projectId, ownerId, 40, {
      status: 'open',
      createdAt: hoursAgo(40),
    });
    expect((await stale()).map((i) => i.key)).toContain(waiting.key);

    const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await decide(waiting.id, future);
    // the decision is itself written moments ago, and neither a comment nor a decision restarts the clock
    expect((await stale()).map((i) => i.key)).not.toContain(waiting.key);

    // a later decision with its date passed no longer holds the issue
    await decide(waiting.id, new Date(Date.now() - 86_400_000).toISOString(), 1);
    expect((await stale()).map((i) => i.key)).toContain(waiting.key);
  });

  it("a master's own dated queue decision does not hide an unblocked issue (ISS-1855 c1)", async () => {
    const queued = await createTestIssue(projectId, ownerId, 41, {
      status: 'open',
      createdAt: hoursAgo(40),
    });
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await db.execute(sql`
      INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
      VALUES (${queued.id}, 'user', ${ownerId}, 'agent', 'record.decision',
              ${JSON.stringify({
                contract: 1,
                fields: [
                  { key: 'decision', value: 'queued, not dispatched' },
                  { key: 'why', value: 'nothing blocks it, queue place 7' },
                  { key: 'until', value: future },
                ],
              })}::jsonb, ${hoursAgo(2).toISOString()})`);
    expect((await stale()).map((i) => i.key)).toContain(queued.key);
  });

  it('holds one naming a person of the project, and not one naming an agent (ISS-1855 c1)', async () => {
    const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const [me] = (await db.execute(sql`
      UPDATE users SET display_name = 'Tuyền' WHERE id = ${ownerId} RETURNING id`)) as unknown as unknown[];
    expect(me).toBeDefined();
    const builder = await createTestUser({ kind: 'agent' });
    await db.execute(sql`UPDATE users SET display_name = 'Builder' WHERE id = ${builder.id}`);
    await db.execute(sql`
      INSERT INTO project_members (project_id, user_id, role) VALUES (${projectId}, ${builder.id}, 'member')`);
    const seqs = { 'waits on Tuyền for the invoice': 42, 'waits on Builder to be free': 43 };
    for (const [why, seq] of Object.entries(seqs)) {
      const issue = await createTestIssue(projectId, ownerId, seq, {
        status: 'open',
        createdAt: hoursAgo(40),
      });
      await db.execute(sql`
        INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
        VALUES (${issue.id}, 'user', ${ownerId}, 'agent', 'record.decision',
                ${JSON.stringify({
                  contract: 1,
                  fields: [
                    { key: 'decision', value: 'hold' },
                    { key: 'why', value: why },
                    { key: 'until', value: until },
                  ],
                })}::jsonb, ${hoursAgo(2).toISOString()})`);
    }
    const keys = (await stale()).map((i) => i.key);
    expect(keys).not.toContain('ISS-42');
    expect(keys).toContain('ISS-43');
  });

  it('names a park kept by stillWaits once a comment lands after that answer, unless a dated decision holds it', async () => {
    const { parksAnsweredByComment } = await import('../../src/issues/park-answer-landed.js');
    const { parkAnswersLine } = await import('../../src/masters/owed-parks.js');
    const kept = await createTestIssue(projectId, ownerId, 21, {
      status: 'needs_info',
      createdAt: hoursAgo(8),
      waitingKind: 'needs_answer',
    });
    const questionId = randomUUID();
    const steps = JSON.stringify([
      { answeredAt: hoursAgo(3).toISOString(), hold: { reason: 'the vendor has not shipped' } },
    ]);
    await db.execute(sql`
      INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, steps)
      VALUES (${questionId}, ${projectId}, ${kept.id}, 'answered', 'human', ${steps}::jsonb)`);
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
      VALUES ('issue', ${kept.id}, 'in_progress', 'needs_info', 'user', 'agent', 'test', ${hoursAgo(6).toISOString()})`);
    const none = (await parksAnsweredByComment(projectId)).filter((p) => p.key === 'ISS-21');
    expect(none).toEqual([]);

    await db.execute(sql`
      INSERT INTO comments (issue_id, author_id, body, created_at)
      VALUES (${kept.id}, ${ownerId}, 'the vendor shipped it', ${hoursAgo(1).toISOString()})`);
    const owed = (await parksAnsweredByComment(projectId)).filter((p) => p.key === 'ISS-21');
    expect(owed).toHaveLength(1);
    expect(owed[0]).toMatchObject({ held: true, questionIds: [questionId], comments: 1 });
    expect(parkAnswersLine(owed)).toContain('issues/<id>/transition');

    const later = new Date(Date.now() + 3 * 86_400_000);
    await decide(kept.id, later.toISOString());
    const dated = (await parksAnsweredByComment(projectId)).filter((p) => p.key === 'ISS-21');
    expect(dated).toEqual([]);
  });

  // ISS-1739: ISS-1470 sat on the master's stale line 537 h although its park waited on a person
  it('leaves a park kept by an answer on a person, however it says so, and lists one kept on the master', async () => {
    const kept = async (seq: number, hold: Doc) => {
      const issue = await createTestIssue(projectId, ownerId, seq, {
        status: 'needs_info',
        createdAt: hoursAgo(600),
        waitingKind: 'needs_answer',
      });
      await db.execute(sql`
        INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, steps)
        VALUES (${randomUUID()}, ${projectId}, ${issue.id}, 'answered', 'human',
                ${JSON.stringify([{ answeredAt: hoursAgo(540).toISOString(), hold }])}::jsonb)`);
      await db.execute(sql`
        INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
        VALUES ('issue', ${issue.id}, 'in_progress', 'needs_info', 'user', 'agent', 'test', ${hoursAgo(560).toISOString()})`);
      return issue.key;
    };
    const stated = await kept(31, { reason: 'Waits on Tuyen to confirm', waitsOn: 'person' });
    const owner = await kept(32, { reason: 'the owner has not decided' });
    const statedMaster = await kept(33, {
      reason: 'the owner ruled; release not cut',
      waitsOn: 'master',
    });
    const words = await kept(34, { reason: 'Waits on a person with database access' });
    const listed = (await stale()).map((i) => i.key);
    expect(listed).not.toContain(stated);
    expect(listed).not.toContain(owner);
    expect(listed).toContain(statedMaster);
    // no party stated and no word of the closed list: still read as the master's, as before
    expect(listed).toContain(words);
  });
});
