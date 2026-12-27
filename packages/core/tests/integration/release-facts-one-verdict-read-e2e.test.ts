// ISS-2304: a release read each criterion's verdicts twice, the second time in a lateral per criterion.
// @direct-test-of packages/core/src/release-batch/carried-verdicts.ts
// @direct-test-of packages/core/src/issues/criteria/lines.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let projectId: string;
let issueId: string;

const at = (minute: number) => `2026-03-01T10:${String(minute).padStart(2, '0')}:00.000Z`;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  const owner = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner)).id;
  issueId = (
    await createTestIssue(projectId, owner, 1, {
      status: 'awaiting_release',
      createdAt: new Date(at(0)),
    })
  ).id;
  const { CLOSE_VERDICT_REASON } = await import('../../src/issues/criteria/close-verdicts.js');
  const criterion = async (n: number) => {
    const id = randomUUID();
    await db.execute(sql`INSERT INTO issue_criteria (id, issue_id, n, position, statement)
      VALUES (${id}, ${issueId}, ${n}, ${n - 1}, ${`criterion ${n}`})`);
    return id;
  };
  const verdict = (
    c: string,
    minute: number,
    v: { verdict: string; kind: string; reason?: string; sha?: string; contract?: string },
  ) =>
    db.execute(sql`INSERT INTO criterion_verdicts
        (criterion_id, issue_id, verdict, reason, identity_kind, commit_sha, contract_ref, contract_version, author_user_id, author_agency, created_at)
      VALUES (${c}, ${issueId}, ${v.verdict}, ${v.reason ?? 'seen'}, ${v.kind}, ${v.sha ?? null},
              ${v.contract ?? null}, ${v.contract ? '1.2.0' : null}, ${owner}, 'human', ${at(minute)})`);
  const commit = await criterion(1);
  await verdict(commit, 1, { verdict: 'fail', kind: 'commit', sha: 'a'.repeat(40) });
  await verdict(commit, 2, { verdict: 'pass', kind: 'commit', sha: 'b'.repeat(40) });
  const contract = await criterion(2);
  await verdict(contract, 3, { verdict: 'short', kind: 'contract', contract: 'store/orders' });
  const closed = await criterion(3);
  await verdict(closed, 4, { verdict: 'fail', kind: 'commit', sha: 'c'.repeat(40) });
  await verdict(closed, 5, {
    verdict: 'pass',
    kind: 'commit',
    sha: 'd'.repeat(40),
    reason: CLOSE_VERDICT_REASON,
  });
  await criterion(4);
}, 300_000);

afterAll(closeWorld);

describe("a release's read of the criteria it carries", () => {
  it('shows each latest verdict as the criteria read does, from the one read of its verdicts', async () => {
    const { loadReleaseFacts } = await import('../../src/release-batch/release-facts.js');
    const { criterionView } = await import('../../src/release-batch/criterion-reading.js');
    const { listCriteriaOf } = await import('../../src/issues/index.js');
    const expected = ((await listCriteriaOf(db, [issueId], true)).get(issueId) ?? []).map((c) =>
      criterionView(c, undefined),
    );
    const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => unknown } }).$client;
    const unsafe = client.unsafe;
    const sent: string[] = [];
    client.unsafe = (...args: unknown[]) => {
      sent.push(String(args[0]));
      return unsafe(...args);
    };
    let facts: Awaited<ReturnType<typeof loadReleaseFacts>>;
    try {
      facts = await withReadMemo(() => loadReleaseFacts(projectId, [issueId], []));
    } finally {
      client.unsafe = unsafe;
    }
    expect(facts.issues.get(issueId)?.criteria).toEqual(expected);
    expect(expected.map((c) => [c.standing, c.identity])).toEqual([
      ['pass', `commit ${'b'.repeat(12)}`],
      ['short', 'contract store/orders@1.2.0'],
      ['fail', `commit ${'c'.repeat(12)}`],
      ['unjudged', null],
    ]);
    expect(sent.filter((t) => /join lateral[\s\S]*criterion_verdicts/i.test(t))).toEqual([]);
    expect(sent.filter((t) => /\(select [\s\S]{0,80}from verdict_builder_facts/i.test(t))).toEqual(
      [],
    );
  });
});
