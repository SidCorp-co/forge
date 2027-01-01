// ISS-2093 c34 (FB-1899): the verdict door and the close read a pass before a reopen one way.
// @direct-test-of packages/core/src/issues/reopen-standing.ts
// @direct-test-of packages/core/src/issues/close-live-unmet.ts
// @direct-test-of packages/core/src/issues/criteria/verdict-release-build.ts
// @direct-test-of packages/core/src/issues/host-landing.ts

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { CLOSE_VERDICT_REASON } from '../../src/issues/criteria/close-verdicts.js';
import { mergeSinceLastReopenSql } from '../../src/issues/host-landing.js';
import {
  standingReopenOf,
  standsAcrossReopen,
  standsAcrossReopenSql,
} from '../../src/issues/reopen-standing.js';
import {
  call,
  close,
  landed,
  lease,
  refusalsOf,
  statusOf,
  useCloseScopeWorld,
} from '../helpers/close-scope-world.js';
import { rows } from '../helpers/factories.js';

useCloseScopeWorld();

// the landing `landed` records, the one commit the door places with no host to read
const BUILD = 'ab12'.repeat(10);
const CRITERIA = ['the list opens', 'the card shows the total', 'the card forms on real data'];
const PASSED = '2026-12-24T09:00:00Z';
const REOPENED = '2026-12-25T17:32:00Z';

async function passBefore(
  issueId: string,
  n: number,
  at = PASSED,
  { verdict = 'pass', reason = 'read on the running build' } = {},
): Promise<void> {
  await rows(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha, created_at)
    SELECT id, issue_id, ${verdict}, ${reason}, 'agent', 'commit', ${BUILD}, ${at}::timestamptz
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL`);
}

async function reopenedAndBack(id: string, at = REOPENED): Promise<void> {
  for (const [from, to, after] of [
    ['awaiting_release', 'reopen', '0'],
    ['reopen', 'in_progress', '30 minutes'],
    ['in_progress', 'awaiting_release', '1 hour'],
  ] as const) {
    await rows(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
      VALUES ('issue', ${id}, ${from}, ${to}, 'system', 'agent', 'fixture', ${at}::timestamptz + ${after}::interval)`);
  }
}

const markedAt = (id: string, at: string) =>
  rows(sql`UPDATE issues SET merged_at = ${at}::timestamptz WHERE id = ${id}`);

async function world(landing: string): Promise<string> {
  const { id } = await landed(CRITERIA, 'awaiting_release', { live: true });
  for (const n of [1, 2, 3]) await passBefore(id, n);
  await reopenedAndBack(id);
  await markedAt(id, landing);
  await lease(id);
  return id;
}

const skip = (issueId: string, n = 3) =>
  call('owner', 'POST', `/api/issues/${issueId}/verdicts`, {
    criterion: n,
    verdict: 'skipped',
    reason: 'Could not form the card without acting on real data.',
    identity: { kind: 'commit', sha: BUILD },
    evidence: [],
  });

async function bothGuards(id: string) {
  const door = await skip(id);
  const shut = await close(id);
  return { door, shut };
}

describe('ISS-2093 c34 a pass recorded before a reopen reads one way at the door and the close', () => {
  it('with nothing landed after the reopen, stands for both: the skip is refused and the close counts it', async () => {
    const id = await world('2026-12-24T08:00:00Z');
    const { door, shut } = await bothGuards(id);
    expect(door.status, JSON.stringify(door.json)).toBe(422);
    expect(refusalsOf(door)[0]?.code).toBe('VERDICT_SKIP_OVER_PASS');
    expect(shut.status, JSON.stringify(shut.json)).toBe(200);
    expect(await statusOf(id)).toBe('closed');
  });

  it('with a landing after the reopen, is stale for both: the skip is taken and the close waits on a new verdict', async () => {
    const id = await world('2026-12-26T10:00:00Z');
    const held = await close(id);
    expect(held.status, JSON.stringify(held.json)).toBe(422);
    expect(refusalsOf(held)[0]?.code).toBe('CLOSE_LIVE_CRITERION_UNMET');
    expect(refusalsOf(held)[0]?.detail).toContain(
      'criterion 3: its newest verdict (`pass`) was recorded before the reopen and a change landed since',
    );
    expect(await statusOf(id)).toBe('awaiting_release');

    const door = await skip(id);
    expect(door.status, JSON.stringify(door.json)).toBe(201);
    for (const n of [1, 2]) await passBefore(id, n, new Date().toISOString());
    const shut = await close(id);
    expect(shut.status, JSON.stringify(shut.json)).toBe(200);
  });

  it("gwork ISS-591's shape: c3's pass before the 17:32Z reopen, nothing landed, a qa skip on 2027-01-01, then the close", async () => {
    const { id } = await landed(CRITERIA, 'awaiting_release', { live: true });
    await passBefore(id, 1, '2026-12-25T10:00:00Z');
    await passBefore(id, 2, '2026-12-25T10:00:00Z');
    await passBefore(id, 3, '2026-12-25T10:05:00Z');
    await reopenedAndBack(id);
    await markedAt(id, '2026-12-25T09:40:00Z');
    await lease(id);
    const { door, shut } = await bothGuards(id);
    expect(refusalsOf(door)[0]?.code).toBe('VERDICT_SKIP_OVER_PASS');
    expect(shut.status, JSON.stringify(shut.json)).toBe(200);
    expect(await statusOf(id)).toBe('closed');
  });

  it('at the boundary, a landing at the reopen instant is not after it, and one later in that same second is', async () => {
    const same = await world(REOPENED);
    const atInstant = await bothGuards(same);
    expect(refusalsOf(atInstant.door)[0]?.code).toBe('VERDICT_SKIP_OVER_PASS');
    expect(atInstant.shut.status, JSON.stringify(atInstant.shut.json)).toBe(200);

    const later = await world('2026-12-25T17:32:00.500Z');
    const inSecond = await bothGuards(later);
    expect(inSecond.door.status, JSON.stringify(inSecond.door.json)).toBe(201);
    expect(inSecond.shut.status, JSON.stringify(inSecond.shut.json)).toBe(422);
    expect(refusalsOf(inSecond.shut)[0]?.detail).toContain(
      'criterion 1: its newest verdict (`pass`)',
    );
    expect(refusalsOf(inSecond.shut)[0]?.detail).not.toContain('criterion 3:');
  });
});

describe('ISS-2093 c35 every reader of a pass across a reopen answers as standsAcrossReopen', () => {
  const LANDINGS = {
    before: '2026-12-24T08:00:00Z',
    atInstant: REOPENED,
    inSecond: '2026-12-25T17:32:00.500Z',
    after: '2026-12-26T10:00:00Z',
  };
  const JUDGED = [
    '2026-12-24T09:00:00Z',
    REOPENED,
    '2026-12-25T17:32:00.000400Z',
    '2026-12-25T17:32:00.001Z',
    '2026-12-26T11:00:00Z',
  ];

  async function sqlReads(id: string, at: string) {
    const [row] = await rows<{ stands: boolean; merged_since: boolean }>(sql`
      SELECT ${standsAcrossReopenSql(sql`i`, sql`${at}::timestamptz`)} AS stands,
             ${mergeSinceLastReopenSql(sql`i`)} AS merged_since
        FROM issues i WHERE i.id = ${id}`);
    return row;
  }

  it('the SQL twin and the TS reading agree on every landing and verdict time, the reopen instant and its millisecond included', async () => {
    const seen: string[] = [];
    for (const [name, landing] of Object.entries(LANDINGS)) {
      const id = await world(landing);
      const standing = await standingReopenOf(db, id);
      for (const at of JUDGED) {
        const read = await sqlReads(id, at);
        expect(read?.stands, `${name} landing, verdict at ${at}`).toBe(
          standsAcrossReopen(standing, at),
        );
        expect(read?.merged_since, `${name} landing: merged since the reopen`).toBe(
          standing.landedSince,
        );
        if (!read?.stands) seen.push(`${name}@${at}`);
      }
    }
    // the rule is not vacuous: a landing after the reopen makes the verdicts at or before it stale
    expect(seen).toEqual([
      `inSecond@${JUDGED[0]}`,
      `inSecond@${JUDGED[1]}`,
      `inSecond@${JUDGED[2]}`,
      `after@${JUDGED[0]}`,
      `after@${JUDGED[1]}`,
      `after@${JUDGED[2]}`,
    ]);
  });

  it('with no reopen, or one undone straight back, every verdict stands in both readings', async () => {
    const { id } = await landed(CRITERIA, 'awaiting_release', { live: true });
    const undone = await world('2026-12-26T10:00:00Z');
    await rows(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
      VALUES ('issue', ${undone}, 'reopen', 'awaiting_release', 'system', 'agent', 'fixture', ${REOPENED}::timestamptz + interval '1 second')`);
    for (const issue of [id, undone]) {
      const standing = await standingReopenOf(db, issue);
      for (const at of JUDGED) {
        expect((await sqlReads(issue, at))?.stands).toBe(standsAcrossReopen(standing, at));
        expect(standsAcrossReopen(standing, at)).toBe(true);
      }
    }
  });
});

describe('ISS-2093 c36 a skip the door takes is never then read as unmet by the close', () => {
  // c3 holds `beneath` (or nothing) before the 17:32Z reopen, nothing landed after it, then a skip
  async function skippedOver(beneath: { verdict: string; reason?: string } | null) {
    const { id } = await landed(CRITERIA, 'awaiting_release', { live: true });
    for (const n of [1, 2]) await passBefore(id, n);
    if (beneath) await passBefore(id, 3, PASSED, beneath);
    await reopenedAndBack(id);
    await markedAt(id, '2026-12-24T08:00:00Z');
    await lease(id);
    const door = await skip(id);
    expect(door.status, JSON.stringify(door.json)).toBe(201);
    return { id, shut: await close(id) };
  }

  it("reads past the skip to the close's own pass beneath it, which the door did not count", async () => {
    const { id, shut } = await skippedOver({ verdict: 'pass', reason: CLOSE_VERDICT_REASON });
    expect(shut.status, JSON.stringify(shut.json)).toBe(200);
    expect(await statusOf(id)).toBe('closed');
  });

  it('a skip with no verdict beneath it is still unmet, and a fail beneath it still reads as a fail', async () => {
    const alone = await skippedOver(null);
    expect(alone.shut.status, JSON.stringify(alone.shut.json)).toBe(422);
    expect(refusalsOf(alone.shut)[0]?.detail).toContain(
      'criterion 3: its newest verdict is `skipped`',
    );
    expect(await statusOf(alone.id)).toBe('awaiting_release');

    const failed = await skippedOver({ verdict: 'fail', reason: 'the card shows no total' });
    expect(failed.shut.status, JSON.stringify(failed.shut.json)).toBe(422);
    const detail = refusalsOf(failed.shut)[0]?.detail ?? '';
    expect(detail).toContain('criterion 3: its newest verdict under a skip is `fail`');
    expect(detail).not.toContain('criterion 1:');
  });
});
