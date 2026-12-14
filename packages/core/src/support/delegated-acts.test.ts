// ISS-1784 (REQ-128 BC-1): the acts a standing delegation opens run their own existing doors, every
// one behind the delegation gate, none ever reaching production, each written on its issue.
// @direct-test-of packages/core/src/support/delegated-acts.ts

import { supportKeepMovingRequestSchema } from '@forge/contracts/support-system';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  binding: vi.fn(),
  deployBindings: vi.fn(),
  names: vi.fn(),
  activity: vi.fn(),
  listIssues: vi.fn(),
  transition: vi.fn(),
  mark: vi.fn(),
  settle: vi.fn(),
  document: vi.fn(),
  reachesProduction: vi.fn(),
  createBatch: vi.fn(),
  deploy: vi.fn(),
  handed: vi.fn(),
  said: vi.fn(),
}));
vi.mock('../integrations/index.js', () => ({
  findBindingWithConnectionById: m.binding,
  listActiveDeployBindingsForProvider: m.deployBindings,
}));
vi.mock('../permissions/index.js', () => ({
  actorFor: (id: string) => ({ id }),
  can: vi.fn(),
  projectResource: (id: string) => ({ id }),
  holderNames: m.names,
}));
vi.mock('../issues/index.js', () => ({
  recordActivityTx: m.activity,
  listIssues: m.listIssues,
  transitionIssueStatus: m.transition,
  applyMergeMarker: m.mark,
  settleReleaseOnMark: m.settle,
}));
vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../credentials/pat-scope.js', () => ({ currentPatScope: () => ({ userId: 'agent-1' }) }));
vi.mock('../project-config/index.js', () => ({
  readProjectDocument: m.document,
  productionSitesOf: (d: { production: unknown[] }) => d.production,
}));
vi.mock('../release-batch/index.js', () => ({
  bindingReachesProduction: m.reachesProduction,
  createReleaseBatch: m.createBatch,
  dispatchCoolifyDeployDirect: m.deploy,
}));
vi.mock('./delivery.js', () => ({ writerOfHandedMessage: m.handed }));
vi.mock('./channel-store.js', () => ({ memberMessage: m.said }));

import { RefusalError } from '../lib/refusal.js';
import { delegatedAct, releaseReachesProductionReason } from './delegated-acts.js';

const room = { id: 'r-1', bindingId: 'b-1', projectId: 'p-1' } as never;
const project = { id: 'p-1', slug: 'forge' };
const delegation = {
  acts: ['dispatch', 'land', 'release_cut', 'deploy'],
  note: 'owner: ship fixes to dev',
};
const teamConfig = (d: unknown = delegation, over: Record<string, unknown> = {}) => ({
  rids: ['g1'],
  agent: { readers: 'team' },
  roomSession: { projects: ['forge'], ...(d ? { delegation: d } : {}) },
  ...over,
});
const live = (config: unknown, active = true) =>
  m.binding.mockResolvedValue({ binding: { active, config } });
const input = (over: Record<string, unknown>) =>
  ({ thread: 't-1', message: 'msg-1', ...over }) as never;
const issue = { id: 'i-1', status: 'draft', reopenCount: 0, mergedAt: null };
const codeOf = (out: { ok: boolean; refusals?: { code: string }[] }) =>
  out.ok ? null : out.refusals?.[0]?.code;
const noDoorRan = () => {
  expect(m.transition).not.toHaveBeenCalled();
  expect(m.mark).not.toHaveBeenCalled();
  expect(m.createBatch).not.toHaveBeenCalled();
  expect(m.deploy).not.toHaveBeenCalled();
  expect(m.activity).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetAllMocks();
  m.names.mockResolvedValue(['chuongld']);
  live(teamConfig());
  m.handed.mockResolvedValue({ key: 'u1', label: 'lan' });
  m.said.mockResolvedValue({ text: 'fix it and ship to dev' });
  m.listIssues.mockResolvedValue({ ok: true, rows: [issue] });
  m.transition.mockResolvedValue({ status: 'open' });
  m.mark.mockResolvedValue({ mark: 'asserted', markDetail: 'claimed' });
  m.createBatch.mockResolvedValue({ version: '1.2.3', runId: 'run-1' });
  m.deploy.mockResolvedValue({ dispatched: true, pendingHumanConfirm: false });
  m.document.mockResolvedValue({ document: { production: [] } });
  m.deployBindings.mockResolvedValue([{ binding: { id: 'bind-dev', config: {} } }]);
  m.reachesProduction.mockResolvedValue(false);
});

describe('criterion 1: a delegated room makes each step through its own door and writes it on the issue', () => {
  it('dispatch admits the issue to open as the room principal, and records it', async () => {
    const out = await delegatedAct(room, input({ do: 'dispatch', issue: 'ISS-9' }), project);
    expect(out.ok).toBe(true);
    expect(m.transition).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'i-1', status: 'draft' }),
      'open',
      { type: 'user', id: 'agent-1', agency: 'agent' },
      expect.objectContaining({ reason: expect.stringContaining('standing delegation') }),
    );
    expect(m.activity.mock.calls[0]?.[1]).toMatchObject({
      issueId: 'i-1',
      action: 'delegated_act',
      payload: {
        act: 'dispatch',
        binding: 'b-1',
        approvedBy: delegation.note,
        messageId: 'msg-1',
        message: 'fix it and ship to dev',
      },
    });
  });
  it("the door's own refusal is passed on by its own name, and nothing is recorded", async () => {
    m.transition.mockRejectedValue(
      new RefusalError(
        [{ code: 'ISSUE_BLOCKED', path: '/', detail: 'blocked' }] as never,
        'ISSUE_BLOCKED',
      ),
    );
    const out = await delegatedAct(room, input({ do: 'dispatch', issue: 'ISS-9' }), project);
    expect(codeOf(out)).toBe('ISSUE_BLOCKED');
    expect(m.activity).not.toHaveBeenCalled();
  });
  it('land marks the merge as an agent, naming the commit, and records it', async () => {
    const out = await delegatedAct(
      room,
      input({ do: 'land', issue: 'ISS-9', commit: 'abc1234' }),
      project,
    );
    expect(out.ok).toBe(true);
    expect(m.mark.mock.calls[0]?.[0]).toMatchObject({
      op: 'mark',
      commit: 'abc1234',
      actor: { agency: 'agent', commentAuthorId: 'agent-1' },
    });
    expect(m.settle).toHaveBeenCalledWith('i-1', expect.objectContaining({ agency: 'agent' }));
    expect(m.activity.mock.calls[0]?.[1]).toMatchObject({ payload: { act: 'land' } });
  });
  it('release_cut cuts the named issues and records the cut on each', async () => {
    const out = await delegatedAct(
      room,
      input({ do: 'release_cut', issues: ['ISS-9', 'ISS-10'] }),
      project,
    );
    expect(out.ok).toBe(true);
    expect(m.createBatch).toHaveBeenCalledWith({
      projectId: 'p-1',
      issueIds: ['i-1', 'i-1'],
      userId: 'agent-1',
    });
    expect(m.activity).toHaveBeenCalledTimes(2);
  });
  it('deploy sends a non-production binding and records it on the issue', async () => {
    const out = await delegatedAct(
      room,
      input({ do: 'deploy', issue: 'ISS-9', target: 'bind-dev' }),
      project,
    );
    expect(out.ok).toBe(true);
    expect(m.deploy).toHaveBeenCalledWith({ projectId: 'p-1', integrationId: 'bind-dev' });
    expect(m.activity.mock.calls[0]?.[1]).toMatchObject({ payload: { act: 'deploy' } });
  });
});

describe('criterion 2: the delegation never deploys production, directly or through a release', () => {
  it('refuses a deploy of a binding that reaches production, by name, and sends nothing', async () => {
    m.reachesProduction.mockResolvedValue(true);
    const out = await delegatedAct(
      room,
      input({ do: 'deploy', issue: 'ISS-9', target: 'bind-dev' }),
      project,
    );
    expect(codeOf(out)).toBe('SUPPORT_DELEGATION_PRODUCTION');
    noDoorRan();
  });
  it('reads a binding whose production reach cannot be read as reaching production', async () => {
    m.reachesProduction.mockRejectedValue(new Error('document unreadable'));
    const out = await delegatedAct(
      room,
      input({ do: 'deploy', issue: 'ISS-9', target: 'bind-dev' }),
      project,
    );
    expect(codeOf(out)).toBe('SUPPORT_DELEGATION_PRODUCTION');
    noDoorRan();
  });
  it('refuses a deploy of a binding the project does not hold', async () => {
    m.deployBindings.mockResolvedValue([]);
    const out = await delegatedAct(
      room,
      input({ do: 'deploy', issue: 'ISS-9', target: 'bind-x' }),
      project,
    );
    expect(out.ok).toBe(false);
    noDoorRan();
  });
  it.each([
    ['on land', { name: 'prod', binding: 'b', trigger: 'on-land' }],
    ['by its provider', { name: 'prod', binding: 'b', trigger: 'provider' }],
    ['outside Forge', { name: 'prod', binding: null, trigger: null }],
  ])('refuses a release cut where production deploys %s', async (_, site) => {
    m.document.mockResolvedValue({ document: { production: [site] } });
    const out = await delegatedAct(room, input({ do: 'release_cut', issues: ['ISS-9'] }), project);
    expect(codeOf(out)).toBe('SUPPORT_DELEGATION_PRODUCTION');
    noDoorRan();
  });
  it('refuses a release cut where the document cannot be read', async () => {
    m.document.mockRejectedValue(new Error('db down'));
    const out = await delegatedAct(room, input({ do: 'release_cut', issues: ['ISS-9'] }), project);
    expect(codeOf(out)).toBe('SUPPORT_DELEGATION_PRODUCTION');
    noDoorRan();
  });
  it('cuts where every production site waits on a person (on-request), and where there is none', async () => {
    m.document.mockResolvedValue({
      document: { production: [{ name: 'prod', binding: 'b', trigger: 'on-request' }] },
    });
    expect(
      (await delegatedAct(room, input({ do: 'release_cut', issues: ['ISS-9'] }), project)).ok,
    ).toBe(true);
    expect(await releaseReachesProductionReason('p-1')).toBeNull();
    m.document.mockResolvedValue({ document: { production: [] } });
    expect(await releaseReachesProductionReason('p-1')).toBeNull();
  });
});

describe('criterion 3: outside a delegated room the act is refused naming the missing permission', () => {
  it.each(['dispatch', 'land', 'release_cut', 'deploy'] as const)(
    'refuses %s where the binding carries no delegation, naming who grants it',
    async (act) => {
      live(teamConfig(null));
      const out = await delegatedAct(
        room,
        input({ do: act, issue: 'ISS-9', issues: ['ISS-9'], target: 'bind-dev' }),
        project,
      );
      expect(codeOf(out)).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
      expect(!out.ok && out.refusals[0]?.detail).toContain('a project admin (chuongld) grants it');
      noDoorRan();
    },
  );
  it('refuses an act the delegation does not name, and an expired delegation, by name', async () => {
    live(teamConfig({ ...delegation, acts: ['dispatch'] }));
    expect(codeOf(await delegatedAct(room, input({ do: 'land', issue: 'ISS-9' }), project))).toBe(
      'SUPPORT_DELEGATION_NOT_GRANTED',
    );
    live(teamConfig({ ...delegation, until: '2020-01-01T00:00:00.000Z' }));
    expect(
      codeOf(await delegatedAct(room, input({ do: 'dispatch', issue: 'ISS-9' }), project)),
    ).toBe('SUPPORT_DELEGATION_EXPIRED');
    noDoorRan();
  });
  it("covers the room's own project only", async () => {
    const out = await delegatedAct(room, input({ do: 'dispatch', issue: 'ISS-9' }), {
      id: 'p-2',
      slug: 'other',
    });
    expect(codeOf(out)).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
    noDoorRan();
  });
  it('is refused where the message is no member message handed to this turn', async () => {
    m.handed.mockResolvedValue(null);
    const out = await delegatedAct(room, input({ do: 'dispatch', issue: 'ISS-9' }), project);
    expect(codeOf(out)).toBe('OPS_ASKER_MESSAGE_UNKNOWN');
    noDoorRan();
  });
  it('is refused where the issue is none of the project’s', async () => {
    m.listIssues.mockResolvedValue({ ok: true, rows: [] });
    const out = await delegatedAct(room, input({ do: 'dispatch', issue: 'ISS-99' }), project);
    expect(codeOf(out)).toBe('OPS_ISSUE_UNKNOWN');
    noDoorRan();
  });
});

describe('criterion 4: a room with outside members cannot use a delegation, granted before or after', () => {
  it.each([
    ['its readers are the users', { agent: { readers: 'users' } }],
    ['an outside agent answers a group', { outsideRids: ['g9'] }],
  ])('refuses the next act, by name, once %s', async (_, over) => {
    live(teamConfig(delegation, over));
    const out = await delegatedAct(room, input({ do: 'dispatch', issue: 'ISS-9' }), project);
    expect(codeOf(out)).toBe('SUPPORT_DELEGATION_ROOM_HAS_OUTSIDERS');
    noDoorRan();
  });
});

describe('criterion 5: revoking the room binding refuses the next act', () => {
  it('makes the act while the binding stands, and refuses the very next once it is off, gone or dropped', async () => {
    const act = () => delegatedAct(room, input({ do: 'dispatch', issue: 'ISS-9' }), project);
    expect((await act()).ok).toBe(true);
    m.transition.mockClear();
    live(teamConfig(), false);
    expect(codeOf(await act())).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
    m.binding.mockResolvedValue(null);
    expect(codeOf(await act())).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
    live(teamConfig(null));
    expect(codeOf(await act())).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
    expect(m.transition).not.toHaveBeenCalled();
  });
});

describe('the keep_moving request', () => {
  const base = { thread: 't-1', message: 'msg-1' };
  it.each([
    [{ do: 'dispatch' }],
    [{ do: 'land' }],
    [{ do: 'release_cut' }],
    [{ do: 'deploy', issue: 'ISS-1' }],
    [{ do: 'deploy', target: '6a1f6f4e-2a3b-4c5d-8e9f-0a1b2c3d4e5f' }],
    [{ do: 'dispatch', issue: 'ISS-1', message: undefined }],
  ])('refuses %j for the field it lacks', (req) => {
    expect(supportKeepMovingRequestSchema.safeParse({ ...base, ...req }).success).toBe(false);
  });
  it('takes each delegated act with its fields', () => {
    for (const req of [
      { do: 'dispatch', issue: 'ISS-1' },
      { do: 'land', issue: 'ISS-1', commit: 'abc1234' },
      { do: 'release_cut', issues: ['ISS-1'] },
      { do: 'deploy', issue: 'ISS-1', target: '6a1f6f4e-2a3b-4c5d-8e9f-0a1b2c3d4e5f' },
    ]) {
      expect(supportKeepMovingRequestSchema.safeParse({ ...base, ...req }).success).toBe(true);
    }
  });
});
