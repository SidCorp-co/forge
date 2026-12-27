/**
 * A release performed by hand on a project with production, recorded through
 * `POST /api/projects/:id/release-records` (`release-batch/recorded.ts:recordPerformedRelease`), is
 * the agent's record under the version it shipped (owner ruling 2026-11-01,
 * `release-is-the-agents-record`): the run wears that version, `metadata.versionCut` says it was
 * `given`, and the Releases list shows it as any other release. Forge reads nothing of production to
 * accept it, so the deployment record reader is planted to fail if anything calls it.
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import {
  F4,
  judgedAll,
  landedIssue,
  ok,
  record,
  seedLandedWorld,
  world,
} from '../helpers/landed-world.js';
import { releaseWorld, seedProduction } from '../helpers/release-world.js';

let projectId: string;
let token: string;

beforeEach(async () => {
  await seedLandedWorld();
  ({ projectId, token } = world);
  await seedProduction({ projectId, ownerId: world.ownerId, probes: 'none' });
});

async function performed(
  seq: number,
  version: string,
): Promise<{ runId: string; version: unknown }> {
  const issue = await landedIssue(seq, F4);
  await judgedAll(issue, F4);
  const res = await record([issue], F4, { version });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body).toMatchObject({ verification: 'recorded', closed: [issue], failed: [] });
  return { runId: String(res.body.runId), version: res.body.version };
}

const versionCutOf = async (runId: string) => {
  const [row] = (await db.execute(sql`
    SELECT release_version, metadata -> 'versionCut' AS cut FROM pipeline_runs WHERE id = ${runId}
  `)) as unknown as Array<{ release_version: string | null; cut: unknown }>;
  return row;
};

describe('a release performed by hand wears the version its agent recorded', () => {
  it('appears on the list with its version and the rule that gave it', async () => {
    const { runId, version } = await performed(1, 'v0.1.0');

    expect(version).toBe('0.1.0');
    expect(await versionCutOf(runId)).toMatchObject({
      release_version: '0.1.0',
      cut: { decided: 'given', attempt: 1 },
    });
    const page0 = await ok(api(token, 'GET', `/api/projects/${projectId}/releases/0.1.0`));
    expect(JSON.stringify(page0)).toContain('"given"');
    const list = await ok(api(token, 'GET', `/api/projects/${projectId}/releases`));
    expect(list.releases).toMatchObject([{ version: '0.1.0', state: 'shipped' }]);
    const page = await api(token, 'GET', `/api/projects/${projectId}/releases/0.1.0`);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
  });

  it('never shares a number with a second one, and the next cut takes the number after both', async () => {
    const first = await performed(1, '0.1.0');
    const second = await performed(2, '0.2.0');

    expect([first.version, second.version]).toEqual(['0.1.0', '0.2.0']);

    await landedIssue(3, F4);
    const list = await ok(api(token, 'GET', `/api/projects/${projectId}/releases`));
    const shown = (list.releases as Array<{ version: string; state: string }>).map((r) => [
      r.version,
      r.state,
    ]);
    expect(shown).toEqual(
      expect.arrayContaining([
        ['0.3.0', 'draft'],
        ['0.2.0', 'shipped'],
        ['0.1.0', 'shipped'],
      ]),
    );
    expect(shown).toHaveLength(3);
  });
});

/**
 * ISS-1864: a draft with no cut and no run holding only work production already serves has a door at
 * `POST releases/:version/standing`: declared live it is recorded as that release, its roster closes and
 * it stops waiting; every other decision on a draft is refused by name and writes nothing.
 */
describe('a draft declared live at the standing door (ISS-1864)', () => {
  const standing = (version: string, body: unknown) =>
    api(token, 'POST', `/api/projects/${projectId}/releases/${version}/standing`, body);
  const draftOf = async () => {
    const list = await ok(api(token, 'GET', `/api/projects/${projectId}/releases`));
    return (
      list.releases as Array<{ version: string; state: string; attentionGroup: string }>
    ).find((r) => r.state === 'draft');
  };

  it('records the draft as the release production serves and ends its wait', async () => {
    const issue = await landedIssue(7, F4);
    await judgedAll(issue, F4);
    const draft = await draftOf();
    expect(draft, 'the landed issue stands as a draft').toBeDefined();
    const version = (draft as { version: string }).version;

    const r = await standing(version, {
      decision: 'live',
      why: 'its code is already served',
      evidence: 'curl /api/version answered its commit',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ version, recorded: { closed: [issue], failed: [] } });
    expect(await draftOf()).toBeUndefined();
    const list = await ok(api(token, 'GET', `/api/projects/${projectId}/releases`));
    expect(
      (list.releases as Array<{ version: string; state: string }>).find(
        (x) => x.version === version,
      ),
    ).toMatchObject({ state: 'shipped' });
  });

  // FB-1408, FB-1608: the refusal of a `carried` entry advises `version: null`
  it('takes `version: null` for a carried issue no shipped release holds, as its refusal advises', async () => {
    await performed(7, '0.1.0');
    const issue = await landedIssue(8, F4);
    const version = (await draftOf())?.version as string;
    const live = (carried: string | null) =>
      standing(version, {
        decision: 'live',
        why: 'declared to settle the draft',
        evidence: 'curl /api/version answered its commit',
        carried: [{ issueId: issue, version: carried }],
      });

    const early = await live('0.1.0');
    expect(JSON.stringify(early.body)).toContain('or `version: null`');

    const r = await live(null);

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({
      recorded: { closed: [], failed: [], unshipped: [{ issueId: issue }] },
    });
    // no shipped release holds it, so it waits for the next one, under no invented record
    expect((await draftOf())?.contents).toBeTruthy();
    const list = await ok(api(token, 'GET', `/api/projects/${projectId}/releases`));
    expect(
      (list.releases as Array<{ version: string; state: string }>).filter(
        (x) => x.state === 'shipped',
      ),
    ).toHaveLength(1);
  });

  it('refuses a supersede on a draft by name, and a lift of a hold it does not carry', async () => {
    await landedIssue(8, F4);
    const version = (await draftOf())?.version as string;
    for (const [body, code] of [
      [{ decision: 'supersede', by: '0.0.1', why: 'x' }, 'RELEASE_STANDING_DRAFT'],
      [{ decision: 'lift', why: 'x' }, 'RELEASE_HOLD_NONE'],
    ] as const) {
      const r = await standing(version, body);
      expect([r.status, JSON.stringify(r.body)]).toEqual([409, expect.stringContaining(code)]);
    }
    expect((await draftOf())?.version).toBe(version);
  });

  const owed = async () => {
    const { releaseActsOwed } = await import('../../src/release-batch/master-owed-acts.js');
    return releaseActsOwed(projectId);
  };
  const pageOf = async (version: string) => {
    const read = await ok(api(token, 'GET', `/api/projects/${projectId}/releases/${version}`));
    return (read as unknown as { release: { waitingOn: { rule: string } } }).release.waitingOn;
  };

  beforeEach(async () => {
    await releaseWorld(() => ({ projectId, ownerId: world.ownerId })).seedReleaseRunner();
  });

  it('takes a condition hold, off the master’s line until lifted, naming who joins after it', async () => {
    await judgedAll(await landedIssue(8, F4), F4);
    const version = (await draftOf())?.version as string;
    expect(await owed(), JSON.stringify(await pageOf(version))).toMatchObject([{ version }]);

    const held = await standing(version, {
      decision: 'hold',
      why: 'the owner cuts it',
      condition: 'the owner says cut',
    });

    expect(held.status, JSON.stringify(held.body)).toBeLessThan(300);
    expect(await owed()).toEqual([]);
    expect((await draftOf())?.version, 'the roster is not closed').toBe(version);
    expect((await pageOf(version)).rule).toContain('while the owner says cut');

    await judgedAll(await landedIssue(9, F4), F4);
    expect(await owed()).toEqual([]);
    expect((await pageOf(version)).rule).toMatch(/joined since: \S+-9/);

    const lifted = await standing(version, { decision: 'lift', why: 'the owner said' });
    expect(lifted.status, JSON.stringify(lifted.body)).toBeLessThan(300);
    expect(await owed()).toMatchObject([{ version }]);
  });

  it('gives a dated hold’s reminder back when an issue joins, naming it', async () => {
    await judgedAll(await landedIssue(8, F4), F4);
    const version = (await draftOf())?.version as string;
    await standing(version, {
      decision: 'hold',
      why: 'after the freeze',
      until: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    });
    expect(await owed()).toEqual([]);

    await judgedAll(await landedIssue(9, F4), F4);

    const back = await owed();
    expect(back).toHaveLength(1);
    expect(back[0]?.act).toMatch(/-9 joined after the hold \(after the freeze\)/);
  });
});
