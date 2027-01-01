// @direct-test-of packages/core/src/servers/rules.ts
import { SERVER_APPROVAL_ACTIONS, serverActionsOf } from '@forge/contracts/servers';
import { effectiveTierAllows } from '@forge/contracts/tiers';
import { describe, expect, it } from 'vitest';
import {
  agentHeld,
  deployVersionRefusal,
  noAgentDetail,
  otherProjectRefusal,
  undeclaredRefusal,
} from './rules.js';

describe('a command addresses only its own project\u2019s declared machines', () => {
  it('refuses a project that declared none, naming the rule (BC-2)', () => {
    expect(undeclaredRefusal('catalog', 0)?.code).toBe('SERVER_PROJECT_UNDECLARED');
    expect(undeclaredRefusal('catalog', 1)).toBeNull();
  });

  it('refuses another project\u2019s machine naming the machine and both projects (BC-3)', () => {
    const owner = { name: 'hub-api', projectId: 'p-hub', projectSlug: 'hub' };
    const refusal = otherProjectRefusal(owner, 'p-cat', 'catalog');
    expect(refusal?.code).toBe('SERVER_OF_OTHER_PROJECT');
    expect(refusal?.detail).toContain('hub-api');
    expect(refusal?.detail).toContain('hub');
    expect(refusal?.detail).toContain('catalog');
    expect(otherProjectRefusal(owner, 'p-hub', 'hub')).toBeNull();
  });
});

describe('what a machine allows', () => {
  it('reads at once everywhere; an ordinary write waits on prod only where the project policy chooses it', () => {
    const dev = serverActionsOf('k8s', 'dev');
    const prod = serverActionsOf('k8s', 'prod');
    expect(dev.filter((a) => !a.writes).every((a) => !a.needsApproval)).toBe(true);
    expect(prod.filter((a) => !a.writes).every((a) => !a.needsApproval)).toBe(true);
    const ordinary = (a: { action: string }) =>
      !SERVER_APPROVAL_ACTIONS.some((x) => x === a.action);
    expect(dev.filter((a) => a.writes && ordinary(a)).every((a) => !a.needsApproval)).toBe(true);
    expect(prod.filter((a) => a.writes && ordinary(a)).every((a) => !a.needsApproval)).toBe(true);
    const held = serverActionsOf(
      'k8s',
      'prod',
      effectiveTierAllows({ production: { write: 'approval' } }).production,
    );
    expect(held.filter((a) => a.writes).every((a) => a.needsApproval)).toBe(true);
    expect(prod.some((a) => a.action === 'set_command')).toBe(true);
  });

  it('exec, delete_pod, scale and delete wait only where the project policy holds a write (ISS-2418 c1)', () => {
    const held = effectiveTierAllows({ development: { write: 'approval' } }).development;
    for (const action of SERVER_APPROVAL_ACTIONS) {
      expect(
        serverActionsOf('k8s', 'prod').find((a) => a.action === action)?.needsApproval,
        action,
      ).toBe(false);
      expect(
        serverActionsOf('k8s', 'dev', held).find((a) => a.action === action)?.needsApproval,
        action,
      ).toBe(true);
    }
  });

  it('offers a plain host no workload edit', () => {
    expect(serverActionsOf('host', 'dev').some((a) => a.action === 'set_command')).toBe(false);
  });
});

describe('a deploy that names a version takes a docker image tag, never latest', () => {
  it('refuses an invalid tag by name, and passes any valid or absent one', () => {
    for (const ok of ['2024-12-01.3', 'release_7', '1.2', 'v01.4.2', 'a'.repeat(128)]) {
      expect(deployVersionRefusal('docker', 'deploy', { version: ok }), ok).toBeNull();
    }
    for (const bad of [
      'latest',
      '.x',
      '-x',
      'a b',
      'a'.repeat(129),
      'sk:live',
      'Bearer abc',
      '',
      4,
      null,
    ]) {
      const refusal = deployVersionRefusal('docker', 'deploy', { version: bad });
      expect(refusal?.code, String(bad)).toBe('SERVER_COMMAND_VERSION_INVALID');
      expect(refusal?.detail.split(/\s+/).length).toBeLessThanOrEqual(20);
    }
    expect(deployVersionRefusal('docker', 'deploy', { version: 'v1.4.2' })).toBeNull();
    expect(deployVersionRefusal('docker', 'deploy', {})).toBeNull();
    expect(deployVersionRefusal('docker', 'restart', { version: 'latest' })).toBeNull();
    expect(deployVersionRefusal('k8s', 'deploy', { image: 'x:1' })).toBeNull();
  });
});

// ISS-2280: rke2-sidcorp was refused "no agent has ever passed on it" while its last order had been
// claimed and had succeeded; the refusal says what is recorded, never "none" beside a claimed command.
describe('a machine no agent holds is refused by what is recorded of its agent', () => {
  const now = new Date('2026-12-28T03:00:00Z');
  const machine = {
    name: 'rke2-sidcorp',
    projectSlug: 'forge',
    holder: null,
    agentSeenAt: null,
    createdAt: '2026-12-16T08:51:36Z',
  };
  const claim = { action: 'logs', state: 'succeeded', claimedAt: '2026-12-25T20:47:04Z' };

  it('names the last claimed command when no pass is stamped', () => {
    const detail = noAgentDetail(machine, claim);
    expect(detail).toContain('no agent pass is recorded on it');
    expect(detail).toContain('a logs at 2026-12-25T20:47:04Z, now succeeded');
    expect(detail).not.toMatch(/ever passed|no claimed command/);
  });

  it('says neither is recorded on a machine with no pass and no claim', () => {
    expect(noAgentDetail(machine, null)).toContain(
      'no agent pass and no claimed command are recorded on it',
    );
  });

  it('names a stale stamp beside the claim, and refuses nothing while the agent is seen', () => {
    const stale = { ...machine, agentSeenAt: '2026-12-27T01:00:00Z' };
    expect(noAgentDetail(stale, claim)).toContain(
      'its agent was last seen at 2026-12-27T01:00:00Z; the last command',
    );
    const seen = { ...machine, agentSeenAt: '2026-12-28T02:55:00Z' };
    expect(agentHeld(seen.agentSeenAt, seen.createdAt, now)).toBe(true);
    expect(agentHeld(stale.agentSeenAt, stale.createdAt, now)).toBe(false);
  });
});

describe('a refusal for an order no agent reaches names who would run it', () => {
  const machine = {
    name: 'sidcorpproxy-epod',
    projectSlug: 'epod',
    holder: null,
    agentSeenAt: null,
  };
  const order = { service: 'sidchat-stg', projectSlug: 'sidchat' };

  it("names the machine's agent as running every service's orders, and the install", () => {
    const said = noAgentDetail(machine, null, { ...order, holderRuns: true });
    expect(said).toContain(
      'An agent of epod runs the orders of every service on sidcorpproxy-epod',
    );
    expect(said).toContain('forge-infra-agent@<project slug>');
  });

  it("names only the service's own project's agent for an order that hands its secrets", () => {
    const said = noAgentDetail(machine, null, { ...order, holderRuns: false });
    expect(said).toContain('only an agent of sidchat runs it');
    expect(said).not.toContain('runs the orders of every service');
  });
});
