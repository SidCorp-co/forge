// REQ-76: each project chooses how tightly Forge gates its agents. The catalog is read where anyone
// can read it (BC-1); a project with no profile keeps today's gates (BC-2); one gate is overridden on
// its own (BC-3); yolo opens an issue and agrees a requirement over their gaps, recording each as
// advice (BC-4, BC-5); the kernel holds under every profile (BC-10); a refusal names its gate, the
// profile and the key (BC-11); a change is made through its own door with a reason and recorded with
// who made it (BC-12); and a failed deploy raises a yolo project to standard, which only a person
// lowers again (BC-13).
//
// @direct-test-of packages/core/src/requirements/agree.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { applyDeploySettlement } from '../../src/release-batch/coolify-confirm.js';
import { raiseOnIncident } from '../../src/release-batch/gate-raise.js';
import { type ApiResponse, api, patToken, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

let projectId: string;
let ownerId: string;
let owner: string;
let member: string;
let agent: string;
let botId: string;

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  owner = await userToken(ownerId);
  const memberId = (await createTestUser({ verified: true })).id;
  await addProjectMember(projectId, memberId, 'member');
  member = await userToken(memberId);
  const bot = await createTestUser({ kind: 'agent' });
  botId = bot.id;
  await addProjectMember(projectId, bot.id, 'admin');
  agent = await patToken(bot.id, [projectId]);
  await seedProjectDocument(projectId, ownerId, {
    environments: {
      beta: { tier: 'staging', deploysFrom: 'main', deployment: { mode: 'external' } },
    } as never,
  });
});

type Gate = { id: string; mode: string; profile: string; from: string; key: string };
type View = {
  declared: boolean;
  revision: number;
  profile: string;
  raised: { from: string; cause: string; ref: string; at: string } | null;
  overrides: Record<string, string>;
  gates: Gate[];
  changes: {
    profileFrom: string | null;
    profileTo: string;
    overridesTo: Record<string, string>;
    actorKind: string;
    cause: string;
    reason: string;
    ref: string | null;
  }[];
};

const gatesOf = async (token = owner): Promise<View> => {
  const r = await api(token, 'GET', `/api/projects/${projectId}/gates`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as unknown as View;
};

const modeOf = (view: View, id: string) => view.gates.find((g) => g.id === id);

async function setGates(
  token: string,
  body: { profile: string; overrides?: Record<string, string>; reason?: string },
): Promise<ApiResponse> {
  const { revision } = await gatesOf();
  return api(token, 'PUT', `/api/projects/${projectId}/gates`, {
    baseRevision: revision,
    overrides: {},
    reason: 'set for this test',
    ...body,
  });
}

const codes = (r: ApiResponse) =>
  ((r.body.error as { refusals?: { code: string }[] } | undefined)?.refusals ?? []).map(
    (x) => x.code,
  );

let seq = 0;
async function issueAt(status: string, over: { requirementId?: string } = {}): Promise<string> {
  const id = randomUUID();
  seq += 1;
  await db.execute(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, requirement_id)
    VALUES (${id}, ${projectId}, ${seq}, ${`issue ${seq}`}, 'draft', ${ownerId}, ${over.requirementId ?? null})
  `);
  if (status !== 'draft') await seedIssueStatus(id, status);
  return id;
}

describe('BC-1: the gate catalog', () => {
  it('lists every policy gate with what it refuses and its default per profile, and the kernel apart, with no credential', async () => {
    const r = await api(null, 'GET', '/api/gates');
    expect(r.status).toBe(200);
    const body = r.body as {
      profiles: string[];
      gates: { id: string; refuses: string; defaults: Record<string, unknown> }[];
      kernel: { id: string }[];
    };
    expect(body.profiles).toEqual(['strict', 'standard', 'yolo']);
    const scope = body.gates.find((g) => g.id === 'scope_hold');
    expect(scope?.refuses).toContain('a scope another live run holds');
    // REQ-79 r6: agents act first; scope_hold is strict's alone
    expect(scope?.defaults).toEqual({ strict: 'enforce', standard: 'off', yolo: 'off' });
    expect(body.kernel.map((k) => k.id)).toEqual(
      expect.arrayContaining(['merged', 'close_in_scope', 'pat_fence']),
    );
    expect(body.gates.map((g) => g.id)).not.toContain('merged');
  });
});

describe('BC-2: a project that set no profile keeps its gates as they were', () => {
  it('reads standard, each keyed gate following its own switch', async () => {
    const view = await gatesOf(member);
    expect(view.profile).toBe('standard');
    expect(view.raised).toBeNull();
    expect(modeOf(view, 'scope_hold')).toMatchObject({ mode: 'off', from: 'profile' });
    expect(modeOf(view, 'approval_admit')).toMatchObject({
      mode: 'off',
      from: 'key',
      key: 'approvals.admit',
    });
  });
});

describe('BC-3 and BC-12: a profile and one override, set through their door and recorded', () => {
  it('sets yolo with scope_hold kept enforced, and records who, when and why', async () => {
    const r = await setGates(owner, {
      profile: 'yolo',
      overrides: { scope_hold: 'enforce' },
      reason: 'POC pace, but two runs must not share a scope',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const view = await gatesOf();
    expect(view.profile).toBe('yolo');
    expect(modeOf(view, 'scope_hold')).toMatchObject({
      mode: 'enforce',
      from: 'override',
      key: 'gates.overrides.scope_hold',
    });
    expect(modeOf(view, 'design_record')).toMatchObject({ mode: 'off', from: 'profile' });
    expect(view.changes[0]).toMatchObject({
      profileFrom: null,
      profileTo: 'yolo',
      overridesTo: { scope_hold: 'enforce' },
      actorKind: 'person',
      cause: 'set',
      reason: 'POC pace, but two runs must not share a scope',
    });
    const stored = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM project_gate_changes WHERE project_id = ${projectId}`,
    );
    expect(stored[0]?.n).toBe(1);
  });

  it('refuses a change with no reason, and one sent through the generic config write', async () => {
    const bare = await setGates(owner, { profile: 'yolo', reason: '   ' });
    expect(bare.status).toBe(422);
    expect(codes(bare)).toEqual(['GATES_REASON_REQUIRED']);

    const held = (await api(owner, 'GET', `/api/projects/${projectId}/config`)).body as {
      revision: number;
      document: Record<string, unknown>;
    };
    const sideways = await api(owner, 'PUT', `/api/projects/${projectId}/config`, {
      baseRevision: held.revision,
      document: { ...held.document, gates: { profile: 'yolo' } },
    });
    expect(codes(sideways)).toEqual(['GATES_WRITTEN_THROUGH_THEIR_DOOR']);
    expect((await gatesOf()).profile).toBe('standard');
  });

  it('refuses a member without project.admin', async () => {
    const r = await setGates(member, { profile: 'yolo' });
    expect(r.status).toBe(403);
  });

  it('keeps the gates when the generic config write changes something else', async () => {
    expect((await setGates(owner, { profile: 'yolo' })).status).toBe(200);
    const held = (await api(owner, 'GET', `/api/projects/${projectId}/config`)).body as {
      revision: number;
      document: Record<string, unknown>;
    };
    const other = await api(owner, 'PUT', `/api/projects/${projectId}/config`, {
      baseRevision: held.revision,
      document: { ...held.document, approvals: { agree: true } },
    });
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect((await gatesOf()).profile).toBe('yolo');
  });

  // ISS-963: jsonb hands the stored gates back with its own key order and the write's parse re-emits
  // the schema's, so a key-order comparison refused every config write once the gates held `raised`
  it('takes a write that leaves raised gates as they stand, and still refuses one that changes them', async () => {
    expect((await setGates(owner, { profile: 'yolo' })).status).toBe(200);
    await raiseOnIncident({
      projectId,
      cause: 'deploy_failed',
      ref: 'deploy 41834060946 failed',
      why: 'the deploy did not come up',
    });
    const held = (await api(owner, 'GET', `/api/projects/${projectId}/config`)).body as {
      revision: number;
      document: Record<string, unknown>;
    };
    expect((held.document.gates as { raised?: unknown }).raised).toMatchObject({
      cause: 'deploy_failed',
    });
    const unchanged = await api(owner, 'PUT', `/api/projects/${projectId}/config`, {
      baseRevision: held.revision,
      document: { ...held.document, approvals: { agree: true } },
    });
    expect(unchanged.status, JSON.stringify(unchanged.body)).toBe(200);

    const again = (await api(owner, 'GET', `/api/projects/${projectId}/config`)).body as {
      revision: number;
      document: Record<string, unknown>;
    };
    const gates = again.document.gates as Record<string, unknown>;
    const changed = await api(owner, 'PUT', `/api/projects/${projectId}/config`, {
      baseRevision: again.revision,
      document: { ...again.document, gates: { ...gates, raised: undefined } },
    });
    expect(codes(changed)).toEqual(['GATES_WRITTEN_THROUGH_THEIR_DOOR']);
    expect((await gatesOf()).raised).toMatchObject({ cause: 'deploy_failed' });
  });
});

describe('BC-4: yolo opens an issue over its gaps', () => {
  it('opens an issue with no requirement and no criteria, recording each gap as advice; strict refuses it', async () => {
    // ISS-845: standard admits an issue on its minimum (title, description, kind); the full
    // checklist is strict's, so the refusal is read there
    expect((await setGates(owner, { profile: 'strict' })).status).toBe(200);
    const held = await issueAt('draft');
    const refused = await api(owner, 'POST', `/api/issues/${held}/transition`, {
      toStatus: 'open',
    });
    expect(refused.status).toBe(422);
    expect(codes(refused)).toEqual(['CHECKLIST_INCOMPLETE', 'CHECKLIST_INCOMPLETE']);
    expect(JSON.stringify(refused.body)).toContain(
      "Gate issue_ready is enforced by this project's gate profile strict (gates.profile)",
    );

    expect((await setGates(owner, { profile: 'yolo' })).status).toBe(200);
    const id = await issueAt('draft');
    const opened = await api(agent, 'POST', `/api/issues/${id}/transition`, { toStatus: 'open' });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const [move] = await rows<{
      answers: { question: string; provenance: string; source: string }[];
    }>(sql`
      SELECT checklist_answers AS answers FROM kernel_transitions
       WHERE entity = 'issue' AND entity_id = ${id} AND to_status = 'open'
    `);
    const waived = (move?.answers ?? []).filter((a) => a.provenance === 'waived');
    // ISS-845: outside strict criteria are written after admission, so only the requirement gap is waived
    expect(waived.map((a) => `${a.question} ${a.source}`).sort()).toEqual([
      'requirement gate:issue_ready:yolo',
    ]);
  });
});

describe('BC-5: yolo agrees a requirement over its checklist gaps', () => {
  async function currentRequirement(): Promise<string> {
    const made = await api(owner, 'POST', `/api/projects/${projectId}/requirements`, {
      title: 'Reminders reach the nurse',
      reason: 'planted',
      criteria: [{ body: 'A nurse sees the reminder' }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const key = String(made.body.key);
    for (const step of ['propose', 'accept']) {
      const r = await api(
        owner,
        'POST',
        `/api/projects/${projectId}/requirements/${key}/revisions/1/${step}`,
        step === 'accept' ? { reason: 'The owner signs revision 1.' } : {},
      );
      expect(r.status, `${step} ${JSON.stringify(r.body)}`).toBe(200);
    }
    return key;
  }

  it('strict refuses the gaps naming the gate; yolo agrees and keeps them as advice', async () => {
    // ISS-845: the requirement checklist advises under standard; strict is where it refuses
    expect((await setGates(owner, { profile: 'strict' })).status).toBe(200);
    const first = await currentRequirement();
    const refused = await api(
      owner,
      'POST',
      `/api/projects/${projectId}/requirements/${first}/agree`,
      {
        revision: 1,
        reason: 'agreed for this test',
      },
    );
    expect(refused.status).toBe(422);
    expect(new Set(codes(refused))).toEqual(new Set(['CHECKLIST_INCOMPLETE']));
    expect(JSON.stringify(refused.body)).toContain('Gate requirement_ready is enforced');

    expect((await setGates(owner, { profile: 'yolo' })).status).toBe(200);
    const agreed = await api(
      owner,
      'POST',
      `/api/projects/${projectId}/requirements/${first}/agree`,
      {
        revision: 1,
        reason: 'agreed for this test',
      },
    );
    expect(agreed.status, JSON.stringify(agreed.body)).toBe(200);
    const [row] = await rows<{ status: string }>(
      sql`SELECT status FROM requirements WHERE project_id = ${projectId} AND req_seq = ${Number(first.slice(4))}`,
    );
    expect(row?.status).toBe('agreed');
  });
});

describe('FB-1649: agreeing a requirement with no current revision names the next acts', () => {
  async function drafted(): Promise<string> {
    const made = await api(owner, 'POST', `/api/projects/${projectId}/requirements`, {
      title: 'Reminders reach the nurse',
      reason: 'planted',
      criteria: [{ body: 'A nurse sees the reminder' }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return String(made.body.key);
  }
  const agreeDetail = async (key: string): Promise<string> => {
    const r = await api(owner, 'POST', `/api/projects/${projectId}/requirements/${key}/agree`, {
      revision: 1,
      reason: 'agreed for this test',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    const refusals = (r.body.error as { refusals: { code: string; detail: string }[] }).refusals;
    const head = refusals.find((x) => x.code === 'REQUIREMENT_REVISION_NOT_CURRENT');
    expect(head, JSON.stringify(refusals)).toBeDefined();
    return head?.detail ?? '';
  };
  const acts =
    'propose its draft revision (`POST /api/projects/:id/requirements/:req/revisions/:n/propose`), then accept it with a reason (`POST /api/projects/:id/requirements/:req/revisions/:n/accept`), then agree it.';

  it('outside strict, names propose then accept and says the master holds both', async () => {
    const detail = await agreeDetail(await drafted());
    expect(detail).toContain(acts);
    expect(detail).toContain('the master holds both acts');
    expect(detail).not.toContain('a person accepts');
    expect(detail).not.toContain('waits on a person');
  });

  it('under strict, names the same acts and the person its gate asks to accept', async () => {
    expect((await setGates(owner, { profile: 'strict' })).status).toBe(200);
    const detail = await agreeDetail(await drafted());
    expect(detail).toContain(acts);
    expect(detail).toContain('The accept waits on a person here');
    expect(detail).toContain('requirements.approve');
    expect(detail).toContain('approval_revisions');
    expect(detail).not.toContain('the master holds both acts');
  });
});

describe('BC-10: the kernel holds under yolo', () => {
  beforeEach(async () => {
    expect((await setGates(owner, { profile: 'yolo' })).status).toBe(200);
  });

  it('still refuses awaiting_release with no recorded merge, and a close with none either', async () => {
    const working = await issueAt('in_progress');
    const unmerged = await api(owner, 'POST', `/api/issues/${working}/transition`, {
      toStatus: 'awaiting_release',
    });
    expect(codes(unmerged)).toContain('MERGE_NOT_RECORDED');

    const waiting = await issueAt('awaiting_release');
    const closed = await api(owner, 'POST', `/api/issues/${waiting}/transition`, {
      toStatus: 'closed',
    });
    expect(codes(closed)).toContain('CLOSE_REQUIRES_SHIPPED');
  });

  it('refuses an override naming a kernel rule, and a mode a gate cannot take', async () => {
    const kernel = await setGates(owner, { profile: 'yolo', overrides: { merged: 'off' } });
    expect(codes(kernel)).toEqual(['GATE_UNKNOWN']);
    expect(JSON.stringify(kernel.body)).toContain('no profile or override relaxes it');
    // REQ-79 r6 BC-12/16 (ISS-845): the declared validation gate is a gate now, enforced by strict
    // and advising elsewhere; it takes no `off`, so a red check is always recorded as debt
    const declaredOff = await setGates(owner, {
      profile: 'yolo',
      overrides: { declared_gate: 'off' },
    });
    expect(codes(declaredOff)).toEqual(['GATE_MODE_UNSUPPORTED']);
    expect(JSON.stringify(declaredOff.body)).toContain('declared_gate');
    const triage = await setGates(owner, {
      profile: 'yolo',
      overrides: { feedback_triage: 'off' },
    });
    expect(codes(triage)).toEqual(['GATE_MODE_UNSUPPORTED']);
  });
});

describe('BC-11: a refusal names the gate, the profile and the key', () => {
  it('under strict, a member filing an issue at open is refused naming approval_admit and gates.profile', async () => {
    expect((await setGates(owner, { profile: 'strict' })).status).toBe(200);
    const r = await api(member, 'POST', `/api/projects/${projectId}/issues`, {
      title: 'Show the reminder',
      status: 'open',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(JSON.stringify(r.body)).toContain(
      "Gate approval_admit is enforced by this project's gate profile strict (gates.profile); gates.overrides.approval_admit relaxes it",
    );
  });
});

describe('BC-13: a failed deploy raises a yolo project, and only a person lowers it', () => {
  async function failedDeploy(): Promise<string> {
    const runId = randomUUID();
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, metadata)
      VALUES (${runId}, ${projectId}, 'system', 'running', now(), '1.2.0',
              ${JSON.stringify({ source: 'release-batch', issueIds: [] })}::jsonb)
    `);
    await applyDeploySettlement(
      {
        runId,
        deliveryId: randomUUID(),
        bindingId: randomUUID(),
        deploymentUuid: 'dep-1',
        targetLabel: 'production',
      },
      'failed',
      'the container exited 137',
    );
    return runId;
  }

  it('raises to standard on the failure, refuses a caller without gates.lower lowering it, and lets one with it', async () => {
    expect((await setGates(owner, { profile: 'yolo' })).status).toBe(200);
    const runId = await failedDeploy();

    const raised = await gatesOf();
    expect(raised.profile).toBe('standard');
    expect(raised.raised).toMatchObject({
      from: 'yolo',
      cause: 'deploy_failed',
      ref: `run ${runId}`,
    });
    expect(raised.changes[0]).toMatchObject({
      profileFrom: 'yolo',
      profileTo: 'standard',
      actorKind: 'forge',
      cause: 'deploy_failed',
    });
    expect(raised.changes[0]?.reason).toBe('The deploy of production failed.');

    // ISS-823 (REQ-12 BC-20): who lowers it is the permission `gates.lower`, never the writer's kind
    const narrow = async (userId: string, extra: string[] = []) =>
      (
        await mintPat({
          userId,
          name: `narrow-${randomUUID().slice(0, 8)}`,
          projectIds: [projectId],
          permissions: ['projects:read', 'projects:write', ...extra] as never,
        })
      ).plaintext;
    const person = await narrow(ownerId);
    const byPersonWithout = await setGates(person, { profile: 'yolo', reason: 'back to speed' });
    expect(byPersonWithout.status).toBe(403);
    expect(codes(byPersonWithout)).toEqual(['GATE_PROFILE_RAISED']);
    expect(JSON.stringify(byPersonWithout.body)).toContain('only a holder of `gates.lower`');
    const byAgentWithout = await setGates(await narrow(botId), {
      profile: 'yolo',
      reason: 'back to speed',
    });
    expect(codes(byAgentWithout)).toEqual(['GATE_PROFILE_RAISED']);
    const tighter = await setGates(await narrow(botId), {
      profile: 'strict',
      reason: 'tighter is fine',
    });
    expect(tighter.status, JSON.stringify(tighter.body)).toBe(200);
    expect((await gatesOf()).raised).toMatchObject({ cause: 'deploy_failed' });

    const byAgentGranted = await setGates(await narrow(botId, ['gates.lower']), {
      profile: 'yolo',
      reason: 'fixed the deploy',
    });
    expect(byAgentGranted.status, JSON.stringify(byAgentGranted.body)).toBe(200);
    const lowered = await gatesOf();
    expect(lowered.profile).toBe('yolo');
    expect(lowered.raised).toBeNull();
    expect(lowered.changes[0]).toMatchObject({ profileTo: 'yolo', actorKind: 'agent' });
  });
});
