/**
 * ISS-2415 c1 (a): every tracker write records the agent and the run that made it. Planted from the
 * 0.4.0-dev.1207 judge: ISS-2430's activity named who wrote each entry but never the run, even for
 * the judge's own verdicts, whose rows name run 09069c4d, and its merge marks recorded run null.
 * A box's call naming its run by `x-forge-run` now leaves that run on the row it writes, whether the
 * row is written in the call (a record) or by the outbox after it (a comment), and a verdict's record
 * is read with its verdict's run.
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestRunSession,
  createTestUser,
} from '../helpers/factories.js';
import { pairTestBox } from '../helpers/paired-box.js';

const BOX_RUN = `b135-${randomUUID().slice(0, 8)}`;
const w = { projectId: '', issueId: '', box: '', owner: '', session: '' };

type Row = { action: string; run: string | null; payload: Record<string, unknown> };

async function feed(): Promise<Row[]> {
  const got = await api(w.owner, 'GET', `/api/issues/${w.issueId}/activity?limit=50`);
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  return (got.body as { items: Row[] }).items;
}

beforeAll(async () => {
  await startQueue({ pollSeconds: 1 });
  const owner = await createTestUser({ verified: true });
  const agent = await createTestUser({ kind: 'agent' });
  w.projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(w.projectId, owner.id, 'owner');
  await addProjectMember(w.projectId, agent.id, 'member');
  w.owner = await userToken(owner.id);
  w.issueId = (
    await createTestIssue(w.projectId, owner.id, 7, {
      status: 'in_progress',
      createdAt: new Date(),
    })
  ).id;
  const box = await pairTestBox(w.projectId, { pairedBy: owner.id, actsAs: agent.id });
  w.box = box.paneToken as string;
  const runId = await createTestRunSession(w.projectId, box.deviceId, new Date(), null);
  await db.execute(sql`
    UPDATE pipeline_runs SET metadata = ${JSON.stringify({ boxRunId: BOX_RUN })}::jsonb
     WHERE id = ${runId}`);
  const [s] = (await db.execute(
    sql`SELECT id FROM agent_sessions WHERE pipeline_run_id = ${runId}`,
  )) as unknown as Array<{ id: string }>;
  w.session = s?.id as string;
});

afterAll(closeWorld);

describe('a write made in a run names that run on the issue’s activity', () => {
  it('records the run on a record written in the call and on a comment the outbox writes after it', async () => {
    const named = { 'x-forge-run': w.session };
    const decided = await api(
      w.box,
      'POST',
      `/api/issues/${w.issueId}/events`,
      {
        kind: 'decision',
        contract: 1,
        fields: [
          { key: 'decision', value: 'Land the records fix in batch b135' },
          { key: 'why', value: 'its judge found the run missing' },
        ],
      },
      named,
    );
    expect(decided.status, JSON.stringify(decided.body)).toBe(201);
    const said = await api(
      w.box,
      'POST',
      `/api/issues/${w.issueId}/comments`,
      { body: 'The run that wrote this is named on the feed.' },
      named,
    );
    expect(said.status, JSON.stringify(said.body)).toBe(201);
    await settleOutbox();

    const rows = await feed();
    expect(rows.find((r) => r.action === 'record.decision')?.run).toBe(BOX_RUN);
    expect(rows.find((r) => r.action === 'comment.created')?.run).toBe(BOX_RUN);
  });

  it('names no run on a write whose call names none', async () => {
    const said = await api(w.owner, 'POST', `/api/issues/${w.issueId}/comments`, {
      body: 'A person writes in no run.',
    });
    expect(said.status, JSON.stringify(said.body)).toBe(201);
    await settleOutbox();
    const own = (await feed()).find(
      (r) => r.action === 'comment.created' && String(r.payload.body).startsWith('A person'),
    );
    expect(own?.run).toBeNull();
  });

  it("reads a verdict's record with the run its verdict row names", async () => {
    const [criterion] = (await db.execute(sql`
      INSERT INTO issue_criteria (issue_id, n, statement, position)
      VALUES (${w.issueId}, 1, 'The feed names the run', 0) RETURNING id`)) as unknown as Array<{
      id: string;
    }>;
    const [verdict] = (await db.execute(sql`
      INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency,
                                      identity_kind, commit_sha, run_session_id)
      VALUES (${criterion?.id}, ${w.issueId}, 'pass', 'read on the feed', 'agent', 'commit',
              ${'ab'.repeat(20)}, ${w.session})
      RETURNING id`)) as unknown as Array<{ id: string }>;
    // the record as a verdict written before ISS-2415 left it: no run in its payload
    await db.execute(sql`
      INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload)
      SELECT ${w.issueId}, 'user', id, 'agent', 'record.verdict',
             ${JSON.stringify({
               contract: 1,
               lead: null,
               fields: [
                 { key: 'verdict-id', value: verdict?.id },
                 { key: 'criterion', value: '1' },
                 { key: 'verdict', value: 'pass' },
               ],
             })}::jsonb
        FROM users LIMIT 1`);
    expect((await feed()).find((r) => r.action === 'record.verdict')?.run).toBe(BOX_RUN);
  });
});
