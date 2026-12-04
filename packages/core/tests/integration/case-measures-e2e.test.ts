// @direct-test-of packages/core/src/cases/measures.ts
// @direct-test-of packages/core/src/project-status/case-measures.ts
// @direct-test-of packages/core/src/project-status/optional-sections.ts
//
// ISS-1536 phase 5 (criterion 6): the case measures are counted from the case record and read on the
// project status (`cases`). Planted: a case resolved after two rounds with no owner, a case escalated
// and answered by the owner ninety minutes later, a case still open. The read carries the counts by
// day; a project with no resolved case and no answered escalation carries no `cases` section.

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

let projectId = '';
let token = '';
const NOW = Date.now();
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const iso = (d: string) => d.slice(0, 10);

type Msg = { role: string; move: string; ago: number; options?: boolean };

async function plant(title: string, state: 'open' | 'resolved', msgs: Msg[]) {
  const id = randomUUID();
  const last = msgs.at(-1);
  await db.execute(sql`
    INSERT INTO cases (id, project_id, title, state, outcome, resolved_at, opened_by_role, last_seq)
    VALUES (${id}, ${projectId}, ${title}, ${state},
            ${state === 'resolved' ? 'done' : null},
            ${state === 'resolved' && last ? at(last.ago) : null}::timestamptz,
            'room_agent', ${msgs.length})
  `);
  for (const [i, m] of msgs.entries()) {
    await db.execute(sql`
      INSERT INTO case_messages (case_id, seq, author_role, author_project_id, move, body, options, created_at)
      VALUES (${id}, ${i + 1}, ${m.role}, ${projectId}, ${m.move}, 'x',
              ${m.options ? JSON.stringify([{ label: 'a' }, { label: 'b' }]) : null}::jsonb,
              ${at(m.ago)}::timestamptz)
    `);
  }
}

const cases = async () => {
  const res = await api(token, 'GET', `/api/projects/${projectId}/status?days=7`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { cases?: Record<string, unknown> }).cases;
};

beforeAll(async () => {
  const userId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(userId)).id;
  await addProjectMember(projectId, userId, 'owner');
  token = await userToken(userId);
});

describe('case measures on the project status', () => {
  it('no resolved case and no answered escalation: no section', async () => {
    await plant('still open', 'open', [{ role: 'room_agent', move: 'wait', ago: 30 }]);
    expect(await cases()).toBeUndefined();
  });

  it('planted: two rounds without an owner, and an escalation answered after ninety minutes', async () => {
    await plant('resolved plain', 'resolved', [
      { role: 'room_agent', move: 'wait', ago: 180 },
      { role: 'master', move: 'wait', ago: 120 },
      { role: 'room_agent', move: 'resolve', ago: 60 },
    ]);
    await plant('escalated', 'open', [
      { role: 'room_agent', move: 'wait', ago: 200 },
      { role: 'master', move: 'wait', ago: 150, options: true },
      { role: 'owner', move: 'say', ago: 60 },
    ]);
    const read = await cases();
    expect(read).toMatchObject({
      resolved: 1,
      rounds: 2,
      roundsPerCase: 2,
      outcomePosts: 1,
      outcomePostsPerCase: 1,
      resolvedWithoutOwner: 1,
      escalationsAnswered: 1,
      escalationAgeMsMean: 90 * 60_000,
      escalationAgeMsMax: 90 * 60_000,
    });
    const days = (
      read as { byDay: { day: string; resolved: number; escalationsAnswered: number }[] }
    ).byDay;
    expect(days.reduce((n, d) => n + d.resolved, 0)).toBe(1);
    expect(days.reduce((n, d) => n + d.escalationsAnswered, 0)).toBe(1);
    expect(days.every((d) => d.day === iso(d.day))).toBe(true);
  });

  it('a case that went through the owner is not resolved without one', async () => {
    await plant('resolved via owner', 'resolved', [
      { role: 'room_agent', move: 'wait', ago: 90, options: true },
      { role: 'owner', move: 'say', ago: 70 },
      { role: 'room_agent', move: 'resolve', ago: 50 },
    ]);
    expect(await cases()).toMatchObject({
      resolved: 2,
      resolvedWithoutOwner: 1,
      escalationsAnswered: 2,
    });
  });
});
