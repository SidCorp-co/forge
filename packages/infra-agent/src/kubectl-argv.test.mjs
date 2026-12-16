// @direct-test-of packages/infra-agent/src/kubectl-argv.mjs
// @direct-test-of packages/infra-agent/src/k8s-guard.mjs

import { describe, expect, it } from 'vitest';
import { classifyKubectl, runKubectl } from './kubectl-argv.mjs';

const dep = JSON.stringify({ metadata: {}, spec: { replicas: 1, selector: { matchLabels: { app: 'shared' } }, template: { spec: { containers: [] } } } });
const pod = (name, rs) => ({ metadata: { name, ownerReferences: rs ? [{ kind: 'ReplicaSet', name: rs }] : [] } });
const PODS = { items: [pod('hub-api-7d9f-b', 'hub-api-7d9f'), pod('hub-api-7d9f-a', 'hub-api-7d9f'), pod('catalog-api-1-x', 'catalog-api-1'), pod('orphan')] };

function ctxOf(over = {}) {
  const log = [];
  return {
    log,
    ctx: {
      mode: 'immediate',
      server: { name: 'rke2', kubeconfig: '/etc/k', namespace: 'default', targets: ['deployment/hub-api', 'statefulset/hub-db', 'service/hub-svc', 'configmap/hub-cfg'], ...over },
      run: async (file, args) => {
        log.push([file, ...args]);
        if (args.includes('pods')) return { code: 0, stdout: JSON.stringify(PODS), stderr: '' };
        if (args.includes('json')) return { code: 0, stdout: dep, stderr: '' };
        return { code: 0, stdout: 'ok DB_PASSWORD=hunter2hunter2', stderr: '' };
      },
    },
  };
}
const refused = async (argv, code, over, mode) => {
  const { ctx, log } = ctxOf(over);
  if (mode) ctx.mode = mode;
  await expect(classifyKubectl(ctx, argv)).rejects.toThrow(new RegExp(code));
  expect(log.filter((a) => !a.includes('get'))).toEqual([]);
};

describe('reads are classified and rewritten onto the machine’s own namespace', () => {
  it('get and describe of a declared object pass; the agent’s kubeconfig and namespace are put in front', async () => {
    const { ctx, log } = ctxOf();
    await runKubectl(ctx, ['kubectl', 'get', 'deploy', 'hub-api', '-o', 'json']);
    expect(log.at(-1)).toEqual(['kubectl', '--kubeconfig', '/etc/k', '-n', 'default', 'get', 'deployment/hub-api', '-o', 'json']);
  });

  it('refuses another project’s workload, a whole-kind list, a secret, all, a comma list, a selector and a namespace flag', async () => {
    await refused(['get', 'deployment/catalog-api'], 'AGENT_TARGET_NOT_ALLOWED');
    await refused(['get', 'pods'], 'AGENT_KUBECTL_NAME_REQUIRED');
    await refused(['get', 'secret', 'db'], 'AGENT_KUBECTL_KIND_UNKNOWN');
    await refused(['get', 'all'], 'AGENT_KUBECTL_KIND_UNKNOWN');
    await refused(['get', 'deploy,svc', 'x'], 'AGENT_KUBECTL_KIND_UNKNOWN');
    await refused(['get', 'deployment/hub-api', '-l', 'app=x'], 'AGENT_KUBECTL_FLAG_REFUSED');
    await refused(['get', 'deployment/hub-api', '-n', 'kube-system'], 'AGENT_KUBECTL_FLAG_REFUSED');
    await refused(['get', 'deployment/hub-api', '--namespace=kube-system'], 'AGENT_KUBECTL_FLAG_REFUSED');
    await refused(['--context', 'prod', 'get', 'deployment/hub-api'], 'AGENT_KUBECTL_FLAG_REFUSED');
    await refused(['get', 'deployment/hub-api', '--kubeconfig=/etc/admin'], 'AGENT_KUBECTL_FLAG_REFUSED');
  });

  it('refuses verbs it cannot classify by name', async () => {
    for (const v of ['apply', 'edit', 'cp', 'proxy', 'auth', 'config', 'run', 'debug', 'label', 'drain']) await refused([v, 'deployment/hub-api'], 'AGENT_KUBECTL_VERB_UNKNOWN');
    await refused(['rollout', 'pause', 'deployment/hub-api'], 'AGENT_KUBECTL_VERB_UNKNOWN');
    await refused(['set', 'serviceaccount', 'deployment/hub-api', 'x'], 'AGENT_KUBECTL_VERB_UNKNOWN');
  });
});

describe('pods are reached only through a declared workload that owns them', () => {
  it('exec on a workload runs in the first owned pod, not the one kubectl would pick', async () => {
    const { ctx } = ctxOf();
    const c = await classifyKubectl(ctx, ['exec', '-it', 'deployment/hub-api', '--', 'sh', '-c', 'id']);
    expect(c.argv).toEqual(['exec', 'pod/hub-api-7d9f-a', '-it', '--', 'sh', '-c', 'id']);
  });

  it('a pod owned by a declared workload is accepted by name; another project’s, a label-sharing one and an orphan are refused', async () => {
    const { ctx } = ctxOf();
    expect((await classifyKubectl(ctx, ['logs', 'pod/hub-api-7d9f-b', '--tail=20'])).argv).toEqual(['logs', 'pod/hub-api-7d9f-b', '--tail=20']);
    await refused(['exec', 'pod/catalog-api-1-x', '--', 'id'], 'AGENT_POD_NOT_OWNED');
    await refused(['logs', 'pod/orphan'], 'AGENT_POD_NOT_OWNED');
    await refused(['port-forward', 'pod/catalog-api-1-x', '8080:80'], 'AGENT_POD_NOT_OWNED');
    await refused(['delete', 'pod/catalog-api-1-x'], 'AGENT_POD_NOT_OWNED');
  });

  it('exec needs a command after --, port-forward only numeric ports, attach and delete of an owned pod pass', async () => {
    await refused(['exec', 'deployment/hub-api'], 'AGENT_KUBECTL_ARGS_UNKNOWN');
    await refused(['port-forward', 'deployment/hub-api', '8080:80', '--address=0.0.0.0'], 'AGENT_KUBECTL_FLAG_REFUSED');
    await refused(['port-forward', 'deployment/hub-api', 'evil'], 'AGENT_KUBECTL_ARGS_UNKNOWN');
    const { ctx } = ctxOf();
    expect((await classifyKubectl(ctx, ['port-forward', 'deployment/hub-api', '8080:80'])).argv).toEqual(['port-forward', 'pod/hub-api-7d9f-a', '8080:80']);
    expect((await classifyKubectl(ctx, ['attach', 'pod/hub-api-7d9f-a', '-i'])).pod).toBeUndefined();
    expect((await classifyKubectl(ctx, ['delete', 'pod/hub-api-7d9f-a'])).argv).toEqual(['delete', 'pod/hub-api-7d9f-a']);
  });

  it('a workload whose selector reaches no owned pod is refused, not widened', async () => {
    const { ctx } = ctxOf();
    ctx.run = async (f, args) => (args.includes('pods') ? { code: 0, stdout: JSON.stringify({ items: [pod('orphan')] }), stderr: '' } : { code: 0, stdout: dep, stderr: '' });
    await expect(classifyKubectl(ctx, ['exec', 'deployment/hub-api', '--', 'id'])).rejects.toThrow(/AGENT_NO_OWNED_POD/);
  });
});

describe('owner-approval acts hold for a free-form argv', () => {
  it('statefulset patch, scale, rollout restart and delete, and delete of a deployment, service or configmap need an approved command', async () => {
    const acts = [
      ['patch', 'statefulset/hub-db', '-p', '{"spec":{}}'],
      ['scale', 'statefulset/hub-db', '--replicas=2'],
      ['rollout', 'restart', 'statefulset/hub-db'],
      ['rollout', 'undo', 'statefulset/hub-db'],
      ['set', 'image', 'statefulset/hub-db', 'c=img:2'],
      ['delete', 'statefulset/hub-db'],
      ['delete', 'deployment/hub-api'],
      ['delete', 'service/hub-svc'],
      ['delete', 'configmap/hub-cfg'],
    ];
    for (const a of acts) {
      await refused(a, 'AGENT_OWNER_APPROVAL_REQUIRED');
      await refused(a, 'AGENT_OWNER_APPROVAL_REQUIRED', undefined, 'auto');
      const { ctx } = ctxOf();
      ctx.mode = 'approved';
      await expect(classifyKubectl(ctx, a)).resolves.toBeTruthy();
    }
  });

  it('a deployment patch, scale and restart, and a rollout status of a statefulset, need no approval', async () => {
    const { ctx } = ctxOf();
    for (const a of [['patch', 'deployment/hub-api', '--type=merge', '-p', '{}'], ['scale', 'deployment/hub-api', '--replicas=3'], ['rollout', 'restart', 'deployment/hub-api'], ['rollout', 'status', 'statefulset/hub-db']]) {
      await expect(classifyKubectl(ctx, a)).resolves.toBeTruthy();
    }
  });

  it('boundary: replicas past 50, a missing replicas, a missing patch body and a scale of a service are refused', async () => {
    await refused(['scale', 'deployment/hub-api', '--replicas=51'], 'AGENT_KUBECTL_FLAG_REFUSED');
    await refused(['scale', 'deployment/hub-api'], 'AGENT_KUBECTL_ARGS_UNKNOWN');
    await refused(['patch', 'deployment/hub-api'], 'AGENT_KUBECTL_ARGS_UNKNOWN');
    await refused(['scale', 'service/hub-svc', '--replicas=1'], 'AGENT_KUBECTL_KIND_UNKNOWN');
  });
});

describe('runKubectl reports the classified call and the output', () => {
  it('runs only the rewritten argv, once classified', async () => {
    const { ctx, log } = ctxOf();
    const r = await runKubectl(ctx, ['exec', 'deployment/hub-api', '--', 'env']);
    expect(r.classified).toEqual({ verb: 'exec', kind: 'deployment', name: 'hub-api', pod: 'hub-api-7d9f-a' });
    expect(log.at(-1).slice(0, 5)).toEqual(['kubectl', '--kubeconfig', '/etc/k', '-n', 'default']);
    expect(log.at(-1)).toContain('pod/hub-api-7d9f-a');
  });
});
