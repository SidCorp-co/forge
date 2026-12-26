/**
 * FB-1540 (ISS-2283 c92): a feedback item's wait is its carrier's and restarts at each landing of it,
 * which is no move of the item's own. A decision on the item whose reversedWhen is a condition holds
 * it off the master's line across those landings, and ends at the item's own next move.
 *
 * @direct-test-of packages/core/src/standing/master-owed.ts
 * @direct-test-of packages/core/src/feedback/list-standing.ts
 */

import { ISSUE_MACHINE } from '@forge/contracts/issue-machine';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestFeedback,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('a condition decision on a feedback item outlasts its carrier (FB-1540)', () => {
  it("holds it across its carrier's landings, until the item itself moves", async () => {
    const { masterStandingsOwed } = await import('../../src/standing/index.js');
    const ownerId = (await createTestUser({ verified: true })).id;
    const projectId = (await createTestProject(ownerId)).id;
    const issue = await createTestIssue(projectId, ownerId, 1, {
      status: 'on_hold',
      createdAt: new Date(Date.now() - 3_600_000),
    });
    const key = await createTestFeedback(projectId, ownerId, 1, [issue.id]);
    const [fb] = (await db.execute(sql`
      SELECT id::text AS id FROM feedback WHERE project_id = ${projectId} AND fb_seq = 1`)) as unknown as {
      id: string;
    }[];
    const move = (decision: 'triaged' | 'routed') =>
      db.execute(sql`
        INSERT INTO feedback_decisions (project_id, feedback_id, decision, route, carrier, decided_by, decided_agency)
        VALUES (${projectId}, ${fb?.id}, ${decision}, 'issue', ${issue.key}, ${ownerId}, 'human')`);
    await move('triaged');
    const res = await api(
      await userToken(ownerId),
      'POST',
      `/api/projects/${projectId}/feedback/${key}/comments`,
      {
        intent: 'decision',
        decision: {
          decision: 'Keep it waiting.',
          reason: 'The cut waits on 0.9.0.',
          reversedWhen: 'until 0.9.0 is cut',
        },
      },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const held = async () => (await masterStandingsOwed(projectId)).holds.has(fb?.id ?? '');
    expect(await held()).toBe(true);
    const land = () =>
      db.execute(sql`
        INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, machine_version,
                                        actor_type, actor_agency, actor_id, source)
        VALUES ('issue', ${issue.id}, 'in_progress', 'on_hold', ${ISSUE_MACHINE.shapes.length},
                'user', 'agent', ${ownerId}, 'test')`);
    await land();
    await land();
    expect(
      await held(),
      "a landing of its carrier restarted the item's wait and ended the hold",
    ).toBe(true);
    await move('routed');
    expect(await held(), "the item's own move ends a condition hold").toBe(false);
  });
});
