/**
 * ISS-1520 (sid-growth, 2026-12-02: beta ISS-614/615 closed as shipped on forge-dev ISS-30, a docs-only
 * write-up, while the build stood open; beta ISS-612 shipped as ISS-26 and stayed open because its
 * Feedback was folded as a duplicate). The follower of a ported Feedback item closes the beta issue
 * only from the dev issues that DELIVER it (`issues.category` says: docs, research, spike and review
 * record), from the least advanced of them; follows a duplicate through its surviving item; names a
 * routed issue the tracker holds no signal on and holds the follow; and takes back a move it made on a
 * record-only issue by itself. forge-beta is the stub HTTP server of `beta-port-world.ts`. Against real
 * Postgres.
 *
 * @direct-test-of packages/core/src/beta-port/mirror.ts
 * @direct-test-of packages/core/src/beta-port/markers.ts
 * @direct-test-of packages/core/src/beta-port/store.ts
 * @direct-test-of packages/core/src/feedback/relations.ts
 * @direct-test-of packages/core/src/db/schema-beta-port.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  betaPortScheduleOn,
  fireOnce,
  putBetaSecret,
  type Say,
  setDevStatus,
} from '../helpers/beta-port-harness.js';
import {
  beta,
  betaIssue,
  outsideGitDocument,
  RULING_AT,
  type StubIssue,
  startBeta,
  stopBeta,
  TOKEN,
  writeRuling,
} from '../helpers/beta-port-world.js';
import { closeWorld, ok, requester, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { TRIAGE_ANSWERS } from '../helpers/triage-answers.js';

let say: Say;
let twin = { id: '', slug: '' };
let betaProjectId = '';
let scheduleId = '';

beforeAll(async () => {
  testEnv();
  const baseUrl = await startBeta();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  const scheduleProjectId = (await createTestProject(ownerId)).id;
  const t = await createTestProject(ownerId);
  twin = { id: t.id, slug: t.slug };
  say = requester(app, { owner: await signUserToken(ownerId) }) as Say;
  betaProjectId = randomUUID();
  beta.projects = [{ id: betaProjectId, slug: twin.slug }];
  beta.configs.set(betaProjectId, outsideGitDocument());
  beta.issues.set(betaProjectId, []);
  scheduleId = await betaPortScheduleOn(say, scheduleProjectId);
  await putBetaSecret(say, scheduleProjectId, 'forge-beta-url', baseUrl);
  await putBetaSecret(say, scheduleProjectId, 'forge-beta-token', TOKEN);
  await writeRuling(scheduleProjectId, RULING_AT);
}, 120_000);

afterAll(async () => {
  await stopBeta();
  await closeWorld();
});

const fire = () => fireOnce(say, scheduleId);
const movesOf = (b: StubIssue) =>
  beta.transitions.filter((t) => t.issueId === b.id).map((t) => t.toStatus);
const commentsOf = (b: StubIssue) => beta.comments.get(b.id) ?? [];

/** A beta issue ported as Feedback by one fire: the issue and the item it became. */
async function ported(seq: number): Promise<{ b: StubIssue; id: string; key: string }> {
  const b = betaIssue(seq);
  beta.issues.get(betaProjectId)?.push(b);
  await fire();
  const [row] = await rows<{ id: string; fb_seq: number }>(
    sql`SELECT f.id, f.fb_seq FROM beta_port_pairs p JOIN feedback f ON f.id = p.dev_feedback_id WHERE p.beta_issue_id = ${b.id}`,
  );
  if (!row) throw new Error(`beta ${b.displayId} was not ported as Feedback`);
  return { b, id: row.id, key: `FB-${row.fb_seq}` };
}

/** A dev issue of a stated category (none where null) standing at `status`. */
async function devIssue(
  category: string | null,
  status: string,
): Promise<{ id: string; key: string }> {
  const made = ok(
    await say('owner', 'POST', `/api/projects/${twin.id}/issues`, {
      title: `work ${randomUUID().slice(0, 8)}`,
      status: 'draft',
      ...(category ? { category } : {}),
    }),
    201,
  );
  if (status === 'closed') {
    await rows(sql`UPDATE issues SET merged_at = now() WHERE id = ${made.id as string}`);
  }
  await setDevStatus(made.id as string, status);
  const [row] = await rows<{ iss_seq: number }>(
    sql`SELECT iss_seq FROM issues WHERE id = ${made.id as string}`,
  );
  return { id: made.id as string, key: `ISS-${row?.iss_seq}` };
}

const triage = async (fbKey: string, body: Record<string, unknown>) =>
  ok(
    await say('owner', 'POST', `/api/projects/${twin.id}/feedback/${fbKey}/triage`, {
      answers: TRIAGE_ANSWERS,
      ...body,
    }),
  );

const routeTo = async (fb: { key: string }, keys: string[]) =>
  ok(
    await say('owner', 'POST', `/api/projects/${twin.id}/feedback/${fb.key}/triage`, {
      answers: TRIAGE_ANSWERS,
      route: 'issue',
      issue: keys.length === 1 ? keys[0] : keys,
    }),
  );

describe('a record-only dev issue never closes the beta issue (ISS-1520 c1)', () => {
  it('leaves beta where it is while the only routed issue is a docs write-up that closed', async () => {
    const fb = await ported(70);
    const docs = await devIssue('docs', 'closed');
    await routeTo(fb, [docs.key]);
    beta.transitions.length = 0;

    const out = await fire();
    expect(movesOf(fb.b)).toEqual([]);
    expect(fb.b.status).toBe('open');
    expect(out.output).not.toContain(docs.key);
  });

  it('closes from the delivering issues alone, when all of them shipped, whatever a record stands at', async () => {
    const fb = await ported(71);
    const docs = await devIssue('docs', 'in_progress');
    const a = await devIssue('feature', 'closed');
    const c = await devIssue('bug', 'awaiting_release');
    await routeTo(fb, [docs.key, a.key, c.key]);
    beta.transitions.length = 0;

    // the least advanced DELIVERING issue leads: c is at the release gate, a record at in_progress is no lead
    await fire();
    expect(movesOf(fb.b)).toEqual(['awaiting_release']);
    expect(commentsOf(fb.b).at(-1)).toBe(
      `forge-dev ${a.key}, ${c.key} (from ${fb.key}) reached awaiting_release; this issue follows it.`,
    );

    await rows(sql`UPDATE issues SET merged_at = now() WHERE id = ${c.id}`);
    await setDevStatus(c.id, 'closed');
    await fire();
    expect(movesOf(fb.b)).toEqual(['awaiting_release', 'closed']);
  });

  it('waits while one of several delivering issues has not landed', async () => {
    const fb = await ported(72);
    const a = await devIssue('feature', 'closed');
    const c = await devIssue('feature', 'in_progress');
    await routeTo(fb, [a.key, c.key]);
    beta.transitions.length = 0;
    await fire();
    expect(movesOf(fb.b)).toEqual([]);
  });
});

describe('a duplicate fold hands the follow to the surviving item (ISS-1520 c2)', () => {
  it('closes the folded item beta issue when the survivor delivery shipped, after telling it once', async () => {
    const survivor = await ported(73);
    const folded = await ported(74);
    const work = await devIssue('feature', 'closed');
    await routeTo(survivor, [work.key]);
    await triage(folded.key, { route: 'duplicate', duplicateOf: survivor.key });
    beta.transitions.length = 0;

    await fire();
    expect(movesOf(folded.b)).toEqual(['closed']);
    expect(commentsOf(folded.b).filter((c) => c.includes('duplicates another item'))).toHaveLength(
      1,
    );
    expect(commentsOf(folded.b).at(-1)).toBe(
      `forge-dev ${work.key} (from ${survivor.key}) reached closed; this issue follows it.`,
    );
    await fire();
    expect(movesOf(folded.b)).toEqual(['closed']);
    expect(commentsOf(folded.b).filter((c) => c.includes('duplicates another item'))).toHaveLength(
      1,
    );
  });

  it('follows every fold into one survivor, each beta issue on its own', async () => {
    const end = await ported(75);
    const first = await ported(76);
    const second = await ported(77);
    const work = await devIssue('bug', 'awaiting_release');
    await routeTo(end, [work.key]);
    await triage(first.key, { route: 'duplicate', duplicateOf: end.key });
    await triage(second.key, { route: 'duplicate', duplicateOf: end.key });
    beta.transitions.length = 0;
    await fire();
    expect(movesOf(first.b)).toEqual(['awaiting_release']);
    expect(movesOf(second.b)).toEqual(['awaiting_release']);
    expect(movesOf(end.b)).toEqual(['awaiting_release']);
  });
});

describe('a routed issue with no delivery signal holds the follow by name (ISS-1520)', () => {
  it('leaves beta open, names the issue in the report at every fire and comments on beta once', async () => {
    const fb = await ported(78);
    const unknown = await devIssue(null, 'closed');
    await routeTo(fb, [unknown.key]);
    beta.transitions.length = 0;

    const first = await fire();
    expect(movesOf(fb.b)).toEqual([]);
    expect(first.output).toContain('BETA_PORT_DELIVERY_UNCLASSIFIED');
    expect(first.output).toContain(unknown.key);
    const said = commentsOf(fb.b).filter((c) => c.includes('BETA_PORT_DELIVERY_UNCLASSIFIED'));
    expect(said).toHaveLength(1);
    await fire();
    expect(
      commentsOf(fb.b).filter((c) => c.includes('BETA_PORT_DELIVERY_UNCLASSIFIED')),
    ).toHaveLength(1);

    // given a category, it follows
    await rows(sql`UPDATE issues SET category = 'feature' WHERE id = ${unknown.id}`);
    await fire();
    expect(movesOf(fb.b)).toEqual(['closed']);
  });
});

describe('a move already made on a record-only issue is taken back by the follower (ISS-1520 c3)', () => {
  /** What the old follower left: beta closed, and the pair recording that it took that move. */
  async function wronglyClosed(seq: number, reachedAs: string) {
    const fb = await ported(seq);
    await rows(
      sql`UPDATE beta_port_pairs SET last_mirrored_status = 'closed', last_tried_status = 'closed', beta_reached = ${reachedAs} WHERE beta_issue_id = ${fb.b.id}`,
    );
    fb.b.status = 'closed';
    return fb;
  }

  it('reopens a beta issue closed on a docs issue, with a comment saying why, once', async () => {
    const fb = await wronglyClosed(79, 'closed');
    const docs = await devIssue('docs', 'closed');
    const build = await devIssue('feature', 'in_progress');
    await routeTo(fb, [docs.key, build.key]);
    beta.transitions.length = 0;

    await fire();
    expect(movesOf(fb.b)).toEqual(['reopen']);
    const said = commentsOf(fb.b).filter((c) => c.startsWith('Correction:'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(docs.key);
    expect(said[0]).toContain(build.key);
    await fire();
    expect(movesOf(fb.b)).toEqual(['reopen']);

    // and the delivery, once it ships, closes it again
    await rows(sql`UPDATE issues SET merged_at = now() WHERE id = ${build.id}`);
    await setDevStatus(build.id, 'closed');
    await fire();
    expect(movesOf(fb.b)).toEqual(['reopen', 'closed']);
  });

  it('leaves a beta issue its own people closed since alone', async () => {
    const fb = await wronglyClosed(80, 'awaiting_release');
    const docs = await devIssue('docs', 'closed');
    await routeTo(fb, [docs.key]);
    beta.transitions.length = 0;
    await fire();
    expect(movesOf(fb.b)).toEqual([]);
  });
});
