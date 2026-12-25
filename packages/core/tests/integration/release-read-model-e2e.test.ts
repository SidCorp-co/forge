/**
 * The release read model a person reads (`release-batch/release-read.ts`): the gate as words, who a
 * release waits on, and the requirements and criteria it carries — through the app's own routes,
 * against real Postgres.
 *
 * @direct-test-of packages/core/src/release-page/sections.ts
 * @direct-test-of packages/contracts/src/release-page.ts
 * @direct-test-of packages/core/src/release-batch/release-view.ts
 * @direct-test-of packages/core/src/development/needs-you-approve-builders.ts
 * @direct-test-of packages/contracts/src/needs-you-decisions.ts
 * @direct-test-of packages/core/src/issues/release-evidence.ts
 */

import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { addVerdict, replaceCriteria } from '../../src/issues/criteria/service.js';
import { userNames } from '../../src/lib/people.js';
import { backgroundRefreshesSettled } from '../../src/release-page/index.js';
import { api, patToken, userToken } from '../helpers/api.js';
import { plantSource } from '../helpers/cleanup-source.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  makeAgreeReady,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';
import { declareControls } from '../helpers/project-controls.js';
import { declareProductionDocument, releaseWorld } from '../helpers/release-world.js';
import { ROLE_WHO } from '../helpers/role-who.js';

// the branch production deploys from reads at the commit the approval names, on a planted host
// that answers no other read, so the world keeps no source host for anything else (ISS-2208)
vi.mock('../../src/integrations/source-host/index.js', async (original) =>
  (await import('../helpers/cleanup-source.js')).mockedSourceHost(await original()),
);

const BETA_SHA = 'e7af41887a0e90ed541bb0dbfb34d4f9cb4f8510';

let projectId: string;
let ownerId: string;
let agentId: string;
const tokens: Record<'owner' | 'member' | 'agent', string> = { owner: '', member: '', agent: '' };

const fx = releaseWorld(() => ({ projectId, ownerId }));
let unplant: (() => void) | null = null;

afterEach(async () => {
  unplant?.();
  // a page read that found its highlights owed starts a refresh; none outlives its test
  await backgroundRefreshesSettled();
});

beforeEach(async () => {
  // the requirement's coverage reads production serving BETA_SHA, so a verdict at it is checked
  // (ISS-489 r3); this world's production declares a source probe, which the plant answers: with
  // none, nothing reads the commit it serves and its issues are weighed at their landings (ISS-957)
  unplant = plantLiveBuild(BETA_SHA);
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  tokens.owner = await userToken(ownerId);
  const member = await createTestUser({ verified: true });
  await addProjectMember(projectId, member.id, 'member');
  tokens.member = await userToken(member.id);
  agentId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agentId, 'admin');
  tokens.agent = await patToken(agentId, [projectId], 'master');
  await fx.seedReleaseRunner();
  const bindingId = await fx.declareProduction({}, 'none');
  await declareProductionDocument({
    projectId,
    ownerId,
    bindingId,
    probes: 'source',
    others: { beta: { tier: 'staging', deployment: { mode: 'external' } } },
  });
  plantSource(projectId, { main: [BETA_SHA] });
});

const call = (who: keyof typeof tokens, method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(tokens[who], method, `/api/projects/${projectId}${path}`, body);

const evidence = {
  evidence: { environment: 'beta', commit: BETA_SHA, reading: 'GET /api/health 200' },
};

type Release = {
  key: string;
  state: string;
  attentionGroup: string;
  waitingOn: { kind: string; who: string; act: string };
  gates: Array<{ code: string; title: string; sentence: string; detail: string }>;
  can: { cut: boolean; decide: boolean; split: boolean };
  requirementsCompleted: Array<{
    key: string;
    completes: boolean;
    advances: Array<{ code: string }>;
    remaining: { issues: string[]; criteria: string[] };
    coverage: { criteria: number; passing: number; judged: number };
  }>;
  issueCriteria: Array<{
    key: string;
    criteria: Array<{ n: number; standing: string; bc: string | null; identity: string | null }>;
  }>;
  contents: Array<{
    requirement: { key: string } | null;
    issues: Array<{ key: string; proof: string }>;
  }>;
  criteria: { proven: number; failing: number; open: number; total: number };
};

const detail = async (who: keyof typeof tokens, version: string) => {
  const r = await call(who, 'GET', `/releases/${version}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.release as Release;
};

const rows = async (query: ReturnType<typeof sql>) => [...(await db.execute(query))];

async function agreedRequirement(): Promise<{ id: string; bc: Record<string, string> }> {
  const created = await call('owner', 'POST', '/requirements', {
    title: 'Reminders',
    reason: 'planted',
    criteria: [{ body: 'A nurse sees the reminder' }, { body: 'A doctor sees the report' }],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const key = String(created.body.key);
  await makeAgreeReady(projectId, Number(key.slice(4)), ownerId);
  for (const [path, body] of [
    [`/requirements/${key}/revisions/1/propose`, {}],
    [`/requirements/${key}/revisions/1/accept`, { reason: 'Accepted for this test.' }],
    [`/requirements/${key}/agree`, { revision: 1, reason: 'Agreed with the owner for this test.' }],
  ] as const) {
    const r = await call('owner', 'POST', path, body);
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  }
  const [req] = await rows(sql`SELECT id FROM requirements WHERE project_id = ${projectId}`);
  const bcs = await rows(
    sql`SELECT id, code FROM requirement_criteria WHERE requirement_id = ${(req as { id: string }).id}`,
  );
  return {
    id: (req as { id: string }).id,
    bc: Object.fromEntries(bcs.map((b) => [String(b.code), String(b.id)])),
  };
}

/** An issue planned against the requirement: its criteria trace `bc`, with the verdicts given. */
async function traceIssue(
  issueId: string,
  requirementId: string,
  criteria: Array<{ bc: string; verdict: 'pass' | 'fail' | null }>,
) {
  await seedIssueStatus(issueId, 'in_progress');
  await db.execute(
    sql`UPDATE issues SET requirement_id = ${requirementId}, planned_revision = 1 WHERE id = ${issueId}`,
  );
  await replaceCriteria(
    issueId,
    criteria.map((c, i) => ({
      n: i + 1,
      statement: `criterion ${i + 1} of ${issueId.slice(0, 4)}`,
      requirementCriterionId: c.bc,
    })),
  );
  for (const [i, c] of criteria.entries()) {
    if (!c.verdict) continue;
    await addVerdict({
      issue: { id: issueId, projectId },
      draft: {
        criterion: i + 1,
        verdict: c.verdict,
        reason: null,
        identity: { kind: 'commit', sha: BETA_SHA },
        evidence: ['vitest'],
      },
      author: { userId: ownerId, deviceId: null, agency: 'human' },
    });
  }
  await seedIssueStatus(issueId, 'awaiting_release');
}

describe('a draft release reads its gate as words', () => {
  it('waits on the master for a missing release note, with the sentence on the face and the code behind it', async () => {
    // REQ-79 r6 BC-16: a missing note holds a strict project's release; outside it the cut drafts it
    await declareControls(projectId, ownerId, { gates: { profile: 'strict' } });
    await fx.insertIssue('awaiting_release', null);
    const list = await call('owner', 'GET', '/releases');
    expect(list.body).toMatchObject({
      releases: [
        {
          key: '0.1.0',
          state: 'draft',
          attentionGroup: 'waiting',
          waitingOn: { kind: 'agent', who: 'Master', act: 'write the release note on ISS-1' },
        },
      ],
      counts: { stuck: 0, waiting: 1, needs_you: 0 },
    });
    const draft = await detail('owner', '0.1.0');
    expect(draft.can).toEqual({ cut: false, decide: false, split: false });
    expect(draft.gates).toHaveLength(1);
    expect(draft.gates[0]).toMatchObject({
      code: 'RELEASE_RECORD_MISSING',
      title: 'Release note missing',
    });
    expect(draft.gates[0]?.sentence).toMatch(/^ISS-1 has no release note/);
    expect(draft.gates[0]?.sentence).not.toMatch(/RELEASE_|\/api\//);
    expect(draft.gates[0]?.detail).toMatch(/RELEASE_RECORD_REMEDY|release note/);
  });

  it('waits on an admin to cut it once nothing holds it, and offers the cut to an admin only', async () => {
    await declareControls(projectId, ownerId, { gates: { profile: 'strict' } });
    await fx.insertIssue('awaiting_release', { section: 'Added', userFacing: 'A new thing' });
    const owner = await detail('owner', '0.1.0');
    // on a strict project only an admin cuts: their one-click decision in Needs you (REQ-48 BC-11, ISS-1058)
    expect(owner).toMatchObject({
      attentionGroup: 'needs_you',
      waitingOn: { kind: 'you', act: 'cut 0.1.0' },
      can: { cut: true },
    });
    const member = await detail('member', '0.1.0');
    expect(member).toMatchObject({
      attentionGroup: 'waiting',
      waitingOn: {
        kind: 'person',
        who: expect.not.stringMatching(ROLE_WHO),
      },
      can: { cut: false },
    });
  });

  it('refuses a version that is neither cut nor the draft, by name', async () => {
    await fx.insertIssue('awaiting_release', { section: 'Added', userFacing: 'A new thing' });
    expect((await call('owner', 'GET', '/releases/0.9.0')).status).toBe(404);
  });
});

type Decision = {
  entity: string;
  key: string;
  topic: string;
  opens: { kind: string; key: string };
  recommended: { answerId: string } | null;
  answers: Array<{ id: string; act: string; path: string; body: unknown; effect: string | null }>;
  proposal: { consequences: string[]; table: { rows: string[][] } | null } | null;
};

const decisions = async (who: keyof typeof tokens) => {
  const r = await call(who, 'GET', '/needs-you/decisions');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.decisions as Decision[]).filter((d) => d.entity === 'release');
};

describe('on a strict project, a draft release nothing holds is its admin’s cut, in Needs you (ISS-1058)', () => {
  beforeEach(() => declareControls(projectId, ownerId, { gates: { profile: 'strict' } }));
  it('offers the holder the cut with the issues it carries, and the press cuts it', async () => {
    const id = await fx.insertIssue('awaiting_release', {
      section: 'Added',
      userFacing: 'A new thing',
    });
    const keys = (await detail('owner', '0.1.0')).contents.flatMap((g) =>
      g.issues.map((i) => i.key),
    );
    expect(keys).toHaveLength(1);
    const [cut, ...more] = await decisions('owner');
    expect(more).toEqual([]);
    expect(cut).toMatchObject({
      key: '0.1.0',
      topic: 'release',
      opens: { kind: 'release', key: '0.1.0' },
      proposal: {
        consequences: [`Cuts 0.1.0 carrying ${keys.join(', ')}`],
        table: { rows: [expect.arrayContaining([keys[0]])] },
      },
    });
    const [press] = cut?.answers ?? [];
    expect(press).toMatchObject({
      act: 'release.cut',
      path: `/api/projects/${projectId}/release-batches`,
      body: { issueIds: [id] },
    });
    const res = await api(tokens.owner, 'POST', press?.path ?? '', press?.body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await decisions('owner')).toEqual([]);
  });

  it('is not offered to a member who may not cut, whose release waits on its holder', async () => {
    await fx.insertIssue('awaiting_release', { section: 'Added', userFacing: 'A new thing' });
    expect(await decisions('member')).toEqual([]);
    expect(await detail('member', '0.1.0')).toMatchObject({
      attentionGroup: 'waiting',
      waitingOn: {
        kind: 'person',
        who: expect.stringContaining(String((await userNames([ownerId])).get(ownerId))),
        act: 'cut 0.1.0',
      },
      can: { cut: false },
    });
  });
});

describe('a release awaiting approval names its approver', () => {
  it('shows a member the holders who can decide by name and never by address', async () => {
    await fx.insertIssue('awaiting_release', { section: 'Added', userFacing: 'A new thing' });
    const cut = await call('owner', 'POST', '/release-batches', {
      issueIds: [(await rows(sql`SELECT id FROM issues WHERE project_id = ${projectId}`))[0]?.id],
    });
    expect(cut.status, JSON.stringify(cut.body)).toBe(201);
    const runId = String(cut.body.runId);
    // an approval that is required and enforced is the approvers' to give; where it is not, the ask
    // holds nothing and the release waits on the master's next attempt (ISS-1537)
    await db.execute(
      sql`UPDATE project_config_documents SET document = jsonb_set(document, '{release,approval,required}', 'true'::jsonb) WHERE project_id = ${projectId}`,
    );
    await declareControls(projectId, ownerId, { gates: { profile: 'strict' } });
    const asked = await call('agent', 'POST', `/release-batches/${runId}/approvals`, evidence);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    // a second person who may decide; the agent's own account is never listed among them (ISS-869)
    const secondId = (await createTestUser({ verified: true })).id;
    await addProjectMember(projectId, secondId, 'admin');
    const several = await detail('member', '0.1.0');
    expect(several.waitingOn).toMatchObject({ kind: 'person', act: 'approve' });
    expect(several.waitingOn.who).toContain(', ');
    expect(several.waitingOn.who).not.toContain(String((await userNames([agentId])).get(agentId)));
    await db.execute(
      sql`UPDATE project_members SET role = 'member' WHERE project_id = ${projectId} AND user_id IN (${secondId}, ${agentId})`,
    );
    const member = await detail('member', '0.1.0');
    expect(member.attentionGroup).toBe('waiting');
    expect(member.waitingOn).toMatchObject({
      kind: 'person',
      act: 'approve',
      who: (await userNames([ownerId])).get(ownerId),
    });
    expect(member.waitingOn.who).not.toContain('@');
    expect(JSON.stringify(member)).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
    const owner = await detail('owner', '0.1.0');
    expect(owner).toMatchObject({ attentionGroup: 'needs_you', can: { decide: true } });
    const agent = await detail('agent', '0.1.0');
    expect(agent.can.decide).toBe(false);
  });
});

describe('the requirements a release completes and the criteria of its issues', () => {
  it('reads each criterion with its standing, the criterion it proves and what it was judged against', async () => {
    const req = await agreedRequirement();
    const a = await fx.insertIssue('awaiting_release', { section: 'Added', userFacing: 'A' });
    const b = await fx.insertIssue('awaiting_release', { section: 'Fixed', userFacing: 'B' });
    await traceIssue(a, req.id, [{ bc: req.bc['BC-1'] as string, verdict: 'pass' }]);
    await traceIssue(b, req.id, [
      { bc: req.bc['BC-2'] as string, verdict: 'pass' },
      { bc: req.bc['BC-2'] as string, verdict: null },
    ]);
    const draft = await detail('owner', '0.1.0');
    const first = draft.issueCriteria.find((i) => i.criteria.length === 1);
    expect(first?.criteria[0]).toMatchObject({
      n: 1,
      standing: 'pass',
      bc: 'BC-1',
      identity: `commit ${BETA_SHA.slice(0, 12)}`,
    });
    const second = draft.issueCriteria.find((i) => i.criteria.length === 2);
    expect(second?.criteria.map((c) => c.standing)).toEqual(['pass', 'unjudged']);
    expect(draft.criteria).toEqual({ proven: 2, failing: 0, open: 1, unproven: 0, total: 3 });
    expect(draft.contents).toHaveLength(1);
    expect(draft.contents[0]?.requirement?.key).toBe('REQ-1');
    expect(draft.contents[0]?.issues.map((i) => i.proof).sort()).toEqual(['open', 'proven']);
  });

  it('is partial while another issue of the requirement is open, and completes once nothing is owed', async () => {
    const req = await agreedRequirement();
    const a = await fx.insertIssue('awaiting_release', { section: 'Added', userFacing: 'A' });
    const b = await fx.insertIssue('awaiting_release', { section: 'Fixed', userFacing: 'B' });
    await traceIssue(a, req.id, [{ bc: req.bc['BC-1'] as string, verdict: 'pass' }]);
    await traceIssue(b, req.id, [{ bc: req.bc['BC-2'] as string, verdict: 'pass' }]);
    const open = await fx.insertIssue('in_progress', null, false);
    await db.execute(
      sql`UPDATE issues SET requirement_id = ${req.id}, planned_revision = 1 WHERE id = ${open}`,
    );
    const partial = (await detail('owner', '0.1.0')).requirementsCompleted[0];
    expect(partial).toMatchObject({ key: 'REQ-1', completes: false });
    expect(partial?.advances.map((x) => x.code).sort()).toEqual(['BC-1', 'BC-2']);
    expect(partial?.remaining.issues).toHaveLength(1);
    await db.execute(sql`UPDATE issues SET merged_at = now() WHERE id = ${open}`);
    await seedIssueStatus(open, 'closed');
    expect((await detail('owner', '0.1.0')).requirementsCompleted[0]).toMatchObject({
      completes: true,
      remaining: { issues: [], criteria: [] },
    });
  });

  it('counts the requirement out of its own criteria, and a verdict that passes one grows passing by one', async () => {
    const req = await agreedRequirement();
    const a = await fx.insertIssue('awaiting_release', { section: 'Added', userFacing: 'A' });
    await traceIssue(a, req.id, [{ bc: req.bc['BC-1'] as string, verdict: null }]);
    const before = (await detail('owner', '0.1.0')).requirementsCompleted[0];
    expect(before?.coverage).toEqual({ criteria: 2, passing: 0, judged: 0 });
    await addVerdict({
      issue: { id: a, projectId },
      draft: {
        criterion: 1,
        verdict: 'pass',
        reason: null,
        identity: { kind: 'commit', sha: BETA_SHA },
        evidence: ['vitest'],
      },
      author: { userId: ownerId, deviceId: null, agency: 'human' },
    });
    const after = (await detail('owner', '0.1.0')).requirementsCompleted[0];
    expect(after?.coverage).toEqual({ criteria: 2, passing: 1, judged: 1 });
    expect(after?.remaining.criteria).toEqual(['BC-2']);
  });

  it('is partial while a criterion fails, naming it', async () => {
    const req = await agreedRequirement();
    const a = await fx.insertIssue('awaiting_release', { section: 'Added', userFacing: 'A' });
    await traceIssue(a, req.id, [
      { bc: req.bc['BC-1'] as string, verdict: 'pass' },
      { bc: req.bc['BC-2'] as string, verdict: 'fail' },
    ]);
    const r = (await detail('owner', '0.1.0')).requirementsCompleted[0];
    expect(r).toMatchObject({ completes: false, remaining: { criteria: ['BC-2'] } });
  });
});
