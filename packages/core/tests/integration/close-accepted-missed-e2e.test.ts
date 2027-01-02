// REQ-151 (ISS-2276 c22-c26): a criterion whose only gap is a past timing closes accepted-missed,
// planted from sidpeak ISS-208 c10, held at `awaiting_release` with nowhere to place it.
// @direct-test-of packages/core/src/issues/close-accepted-missed.ts
// @direct-test-of packages/core/src/issues/close-in-scope.ts
// @direct-test-of packages/core/src/issues/criteria/moved.ts
// @direct-test-of packages/core/src/issues/criteria/service.ts
// @direct-test-of packages/core/src/issues/project-issue-routes.ts

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  call,
  close,
  failVerdict,
  landed,
  lease,
  refusalsOf,
  statusOf,
  useCloseScopeWorld,
} from '../helpers/close-scope-world.js';
import { rows } from '../helpers/factories.js';

useCloseScopeWorld();

const PAST = '2026-12-01T09:00:00.000Z';
const REASON =
  'the list was written after the deploy; its content is complete and the deploy is past';

async function shortVerdict(issueId: string, n: number): Promise<void> {
  await rows(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
    SELECT id, issue_id, 'short', 'the list is complete, written after the deploy', 'agent', 'commit', repeat('a', 40)
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL`);
}

const missed = (extra: Record<string, unknown> = {}) => ({
  unmet: [{ criterion: 2, to: 'accepted_missed', reason: REASON, timingPassedAt: PAST, ...extra }],
});

describe('a criterion whose only gap is a past timing closes accepted-missed (REQ-151)', () => {
  it('closes naming it accepted-missed, and every read shows it accepted-missed, never met', async () => {
    const { id } = await landed(['the export runs', 'the list is written before the deploys']);
    await shortVerdict(id, 2);
    await lease(id);
    const r = await close(id, missed());
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(await statusOf(id)).toBe('closed');

    const read = await call('holder', 'GET', `/api/issues/${id}/criteria`);
    const body = read.json as {
      criteria: Array<{ n: number }>;
      retired: Array<{
        n: number;
        acceptedMissed: {
          reason: string;
          by: string | null;
          at: string;
          timingPassedAt: string;
        } | null;
      }>;
    };
    expect(body.criteria.map((c) => c.n)).toEqual([1]);
    const held = body.retired.find((c) => c.n === 2);
    expect(held?.acceptedMissed?.reason).toBe(REASON);
    expect(held?.acceptedMissed?.timingPassedAt).toBe(PAST);
    expect(held?.acceptedMissed?.by).toBeTruthy();
    expect(held?.acceptedMissed?.at).toBeTruthy();

    const [notice] = await rows<{ body: string }>(sql`
      SELECT body FROM comments WHERE issue_id = ${id} AND body LIKE 'Closed met in scope%'`);
    expect(notice?.body).toContain('criterion 2 accepted-missed');
    const { goneNumberSaid } = await import('../../src/issues/criteria/moved.js');
    const { db } = await import('../../src/db/client.js');
    expect(await goneNumberSaid(db, id, 2)).toContain('accepted-missed, never met or passed');

    // ISS-2276 c23: the issue's own read and its activity say it too
    const issue = (await call('holder', 'GET', `/api/issues/${id}`)).json as {
      acceptedMissed: Array<{ n: number; reason: string }>;
    };
    expect(issue.acceptedMissed).toEqual([expect.objectContaining({ n: 2, reason: REASON })]);
    const [line] = await rows<{ payload: { n: number; reason: string } }>(sql`
      SELECT payload FROM activity_log WHERE issue_id = ${id} AND action = 'issue.criterionAcceptedMissed'`);
    expect(line?.payload).toMatchObject({ n: 2, reason: REASON });
  });

  it('refuses accepted-missed with no reason by name, saying a reason is required', async () => {
    const { id } = await landed(['the export runs', 'the list is written before the deploys']);
    await shortVerdict(id, 2);
    await lease(id);
    const r = await close(id, missed({ reason: undefined }));
    expect(r.status, JSON.stringify(r.json)).toBe(422);
    const [first] = refusalsOf(r);
    expect(first?.code).toBe('CLOSE_ACCEPTED_MISSED_REASON_REQUIRED');
    expect(first?.detail).toContain('a reason is required');
    expect(await statusOf(id)).toBe('awaiting_release');
  });

  it('refuses a criterion that can still be met, naming the ways to place it', async () => {
    const { id } = await landed(['the export runs', 'the list is written before the deploys']);
    await lease(id);
    await shortVerdict(id, 2);
    const ahead = await close(id, missed({ timingPassedAt: '2099-01-01T00:00:00.000Z' }));
    expect(refusalsOf(ahead)[0]?.code).toBe('CLOSE_CRITERION_UNPLACED');
    expect(refusalsOf(ahead)[0]?.detail).toContain('it can still be met');
    expect(refusalsOf(ahead)[0]?.detail).toContain('an issue the next batch works');
    const unsent = await close(id, missed({ timingPassedAt: undefined }));
    expect(refusalsOf(unsent)[0]?.detail).toContain('`timingPassedAt`');
    await failVerdict(id, 2);
    const gap = await close(id, missed());
    expect(refusalsOf(gap)[0]?.code).toBe('CLOSE_CRITERION_UNPLACED');
    expect(refusalsOf(gap)[0]?.detail).toContain('a gap in its content');
    expect(refusalsOf(gap)[0]?.detail).toContain('the requirement the issue serves');
    const other = await close(id, { unmet: [{ criterion: 2, to: 'requirement', reason: REASON }] });
    expect(refusalsOf(other)[0]?.detail).toContain('go only with `"to":"accepted_missed"`');
    expect(await statusOf(id)).toBe('awaiting_release');
  });

  it('names accepted-missed as a way through in the CLOSE_CRITERION_UNPLACED refusal', async () => {
    const { id } = await landed(['the export runs', 'the list is written before the deploys']);
    await shortVerdict(id, 2);
    await lease(id);
    const r = await close(id);
    const [first] = refusalsOf(r);
    expect(first?.code).toBe('CLOSE_CRITERION_UNPLACED');
    expect(first?.detail).toContain('its only gap is a timing already past, accepted-missed');
    expect(first?.detail).toContain('"to":"accepted_missed"');
  });
});
