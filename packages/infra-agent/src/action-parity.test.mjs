// @direct-test-of packages/contracts/src/servers.ts
// @direct-test-of packages/infra-agent/src/coolify.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
// @direct-test-of packages/infra-agent/src/host.mjs
// @direct-test-of packages/infra-agent/src/k8s.mjs

import { SERVER_ENVIRONMENTS, SERVER_KINDS, serverActionsOf } from '@forge/contracts/servers';
import { describe, expect, it } from 'vitest';
import { coolifyActions } from './coolify.mjs';
import { dockerActions } from './docker.mjs';
import { hostActions } from './host.mjs';
import { k8sActions } from './k8s.mjs';

const EXECUTORS = { docker: dockerActions, k8s: k8sActions, coolify: coolifyActions, host: hostActions };

// A context that refuses to touch anything: an action with a body fails on it (or on a missing
// parameter), and only an action the agent has none for answers AGENT_ACTION_UNSUPPORTED.
const stop = () => {
  throw new Error('parity probe: nothing may run');
};
const probe = { server: { name: 'probe', targets: [], kubeconfig: '/none', shell: {} }, mode: 'immediate', env: {}, params: {}, run: stop, toFile: stop, digest: stop, fetch: stop, now: () => new Date(0) };

async function refusedAsUnsupported(executor, action) {
  const fn = executor[action];
  if (typeof fn !== 'function') return true;
  try {
    await fn(probe);
  } catch (e) {
    return e?.code === 'AGENT_ACTION_UNSUPPORTED';
  }
  return false;
}

describe('core offers only what the agent runs', () => {
  for (const kind of SERVER_KINDS) {
    it(`a ${kind} machine's offered actions are all held by the agent's ${kind} executor`, async () => {
      const offered = new Set();
      for (const environment of SERVER_ENVIRONMENTS) for (const a of serverActionsOf(kind, environment)) offered.add(a.action);
      const refused = [];
      for (const action of offered) if (await refusedAsUnsupported(EXECUTORS[kind], action)) refused.push(action);
      expect(refused, `core offers these on a ${kind} machine but the agent refuses them by name`).toEqual([]);
    });
  }

  it('the probe goes red on an action the agent does not hold (planted: a coolify set_command)', async () => {
    expect(await refusedAsUnsupported(coolifyActions, 'set_command')).toBe(true);
    expect(serverActionsOf('coolify', 'prod').map((a) => a.action)).not.toContain('set_command');
  });
});
