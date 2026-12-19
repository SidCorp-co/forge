// @direct-test-of packages/core/src/servers/rules.ts
import { SERVER_APPROVAL_ACTIONS, serverActionsOf } from '@forge/contracts/servers';
import { describe, expect, it } from 'vitest';
import { deployVersionRefusal, otherProjectRefusal, undeclaredRefusal } from './rules.js';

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
  it('reads at once everywhere; a write waits for approval on prod only', () => {
    const dev = serverActionsOf('k8s', 'dev');
    const prod = serverActionsOf('k8s', 'prod');
    expect(dev.filter((a) => !a.writes).every((a) => !a.needsApproval)).toBe(true);
    expect(prod.filter((a) => !a.writes).every((a) => !a.needsApproval)).toBe(true);
    const ordinary = (a: { action: string }) =>
      !SERVER_APPROVAL_ACTIONS.some((x) => x === a.action);
    expect(dev.filter((a) => a.writes && ordinary(a)).every((a) => !a.needsApproval)).toBe(true);
    expect(prod.filter((a) => a.writes).every((a) => a.needsApproval)).toBe(true);
    expect(prod.some((a) => a.action === 'set_command')).toBe(true);
  });

  it('exec, delete_pod, scale and delete wait for approval on dev too', () => {
    const dev = serverActionsOf('k8s', 'dev');
    for (const action of SERVER_APPROVAL_ACTIONS) {
      expect(dev.find((a) => a.action === action)?.needsApproval, action).toBe(true);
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
