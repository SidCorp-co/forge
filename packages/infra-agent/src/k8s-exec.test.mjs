// @direct-test-of packages/infra-agent/src/k8s.mjs
// ISS-2280 c12 (ISS-2233 c2): exec with no container named never lands in the pod's default container.

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { k8sActions } from './k8s.mjs';

const workload = (names) =>
  JSON.stringify({ metadata: { generation: 1 }, spec: { replicas: 1, selector: { matchLabels: { app: 'hub' } }, template: { spec: { containers: names.map((name) => ({ name, image: `${name}:1` })) } } }, status: { readyReplicas: 1 } });
const PODS = JSON.stringify({ items: [{ metadata: { name: 'hub-api-7d9f-a', ownerReferences: [{ kind: 'ReplicaSet', name: 'hub-api-7d9f' }] } }] });

function k8s(names, params) {
  const log = [];
  const ctx = {
    server: { name: 'rke2', kind: 'k8s', environment: 'production', targets: ['deployment/hub-api'], kubeconfig: '/k', namespace: 'n', stateDir: join(tmpdir(), 'forge-infra-k8s-exec-state') },
    mode: 'immediate',
    env: {},
    params: { target: 'deployment/hub-api', command: ['php', '-v'], ...params },
    run: async (_file, args) => {
      log.push(args);
      return { code: 0, stdout: args.includes('exec') ? 'PHP 8.3' : args.includes('pods') ? PODS : workload(names), stderr: '' };
    },
  };
  return { ctx, execs: () => log.filter((a) => a.includes('exec')) };
}

describe('exec on a multi-container pod (ISS-2280 c12)', () => {
  it('refuses an exec that names no container, listing the containers, and runs nothing', async () => {
    const { ctx, execs } = k8s(['nginx', 'php-fpm']);
    await expect(k8sActions.exec(ctx)).rejects.toThrow(/AGENT_PARAM_INVALID.*nginx, php-fpm/);
    expect(execs()).toEqual([]);
  });
  it('runs in the container named, and in the only one a single-container pod has', async () => {
    const named = k8s(['nginx', 'php-fpm'], { container: 'php-fpm' });
    expect((await k8sActions.exec(named.ctx)).ok).toBe(true);
    expect(named.execs()[0]).toEqual(expect.arrayContaining(['-c', 'php-fpm']));
    const single = k8s(['api']);
    expect((await k8sActions.exec(single.ctx)).ok).toBe(true);
    expect(single.execs()[0]).toEqual(expect.arrayContaining(['-c', 'api']));
  });
  it('refuses a container the pod does not run', async () => {
    await expect(k8sActions.exec(k8s(['nginx', 'php-fpm'], { container: 'redis' }).ctx)).rejects.toThrow(/AGENT_PARAM_INVALID/);
  });
});
