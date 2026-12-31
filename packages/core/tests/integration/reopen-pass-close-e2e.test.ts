// ISS-2093 c10: with nothing landed since a reopen, only a later pass closes.
// @direct-test-of packages/core/src/issues/reopen-close.ts
// @direct-test-of packages/core/src/issues/reopen-standing.ts
// @direct-test-of packages/core/src/issues/close-live-unmet.ts

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  close,
  landed,
  lease,
  refusalsOf,
  statusOf,
  useCloseScopeWorld,
} from '../helpers/close-scope-world.js';
import { rows } from '../helpers/factories.js';

useCloseScopeWorld();

const BUILD = '4c'.repeat(20);
const CRITERIA = ['the field is listed', 'the field is sortable'];

async function verdict(issueId: string, n: number, value = 'pass'): Promise<void> {
  await rows(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
    SELECT id, issue_id, ${value}, 'read on the running build', 'agent', 'commit', ${BUILD}
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL`);
}

async function reopen(id: string): Promise<void> {
  await rows(sql`
    INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
    VALUES ('issue', ${id}, 'awaiting_release', 'reopen', 'system', 'agent', 'fixture', clock_timestamp())`);
}

const reopened = async () => {
  const { id } = await landed(CRITERIA, 'reopen', { live: true });
  await reopen(id);
  return id;
};

describe('ISS-2093 c10 a reopened issue closes on the passes recorded since its reopen', () => {
  it('closes from reopen once every live criterion passed after it', async () => {
    const id = await reopened();
    await verdict(id, 1);
    await verdict(id, 2);
    const r = await close(id);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(await statusOf(id)).toBe('closed');
  });

  it('is refused by name for one criterion without a passing verdict since the reopen', async () => {
    for (const [plant, said] of [
      [async () => {}, 'criterion 2: it has no verdict since the reopen'],
      [
        async (id: string) => verdict(id, 2, 'skipped'),
        'criterion 2: its newest verdict is `skipped`',
      ],
    ] as const) {
      const id = await reopened();
      await verdict(id, 1);
      await plant(id);
      const r = await close(id);
      expect(r.status, JSON.stringify(r.json)).toBe(422);
      expect(refusalsOf(r)[0]?.code).toBe('REOPEN_NOT_BY_REQUIREMENT_FAIL');
      expect(refusalsOf(r)[0]?.detail).toContain(said);
      expect(refusalsOf(r)[0]?.detail).not.toContain('criterion 1:');
      expect(await statusOf(id)).toBe('reopen');
    }
  });

  // ISS-2389 (Sentry FORGE-DEV-CORE-4P): the count of `unmet` sent rode `details.unmet`, which this
  // refusal maps as `{criterion, why}[]`, so the close answered 500 `unmet.map is not a function`
  it('refuses `unmet` on the close of a reopen with nothing landed since, by name, never a 500', async () => {
    const id = await reopened();
    await verdict(id, 1);
    await verdict(id, 2);
    const r = await close(id, { unmet: [{ criterion: 2, to: 'requirement' }] });
    expect(r.status, JSON.stringify(r.json)).toBe(422);
    const [first] = refusalsOf(r) as Array<{ code: string; detail: string; details?: unknown }>;
    expect(first?.code).toBe('REOPEN_NOT_BY_REQUIREMENT_FAIL');
    expect(first?.detail).toContain('Send the close without `unmet`');
    expect(first?.details).toMatchObject({ passes: 'UNMET_NOT_APPLICABLE', unmet: [] });
    expect(await statusOf(id)).toBe('reopen');
  });

  it('does not count a pass recorded before the reopen', async () => {
    const { id } = await landed(CRITERIA, 'reopen', { live: true });
    await verdict(id, 1);
    await verdict(id, 2);
    await reopen(id);
    const r = await close(id);
    expect(r.status, JSON.stringify(r.json)).toBe(422);
    expect(refusalsOf(r)[0]?.detail).toContain('was recorded before the reopen');
  });

  it("holds the holder's close from awaiting_release to the same rule", async () => {
    const { id } = await landed(CRITERIA, 'awaiting_release', { live: true });
    await reopen(id);
    await lease(id);
    const r = await close(id);
    expect(r.status, JSON.stringify(r.json)).toBe(422);
    expect(refusalsOf(r)[0]?.code).toBe('CLOSE_LIVE_CRITERION_UNMET');
    expect(refusalsOf(r)[0]?.detail).toContain('criterion 1: it has no verdict since the reopen');
    expect(await statusOf(id)).toBe('awaiting_release');
  });

  it('keeps the no-verdict-never-holds rule once a new landing followed the reopen', async () => {
    const { id } = await landed(CRITERIA, 'awaiting_release', { live: true });
    await reopen(id);
    await rows(sql`UPDATE issues SET merged_at = clock_timestamp() WHERE id = ${id}`);
    await lease(id);
    const r = await close(id);
    expect(r.status, JSON.stringify(r.json)).toBe(200);

    const fixed = await reopened();
    await rows(sql`UPDATE issues SET merged_at = clock_timestamp() WHERE id = ${fixed}`);
    const direct = await close(fixed);
    expect(direct.status, JSON.stringify(direct.json)).toBe(422);
    expect(refusalsOf(direct)[0]?.code).toBe('REOPEN_NOT_BY_REQUIREMENT_FAIL');
  });
});
