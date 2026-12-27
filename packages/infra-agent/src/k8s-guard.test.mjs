// @direct-test-of packages/infra-agent/src/k8s-guard.mjs
// @direct-test-of packages/infra-agent/src/k8s.mjs
// @direct-test-of packages/infra-agent/src/docker.mjs
// @direct-test-of packages/infra-agent/src/config.mjs
// @direct-test-of packages/infra-agent/src/scrub.mjs

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAgent } from './agent.mjs';
import { parseConfig } from './config.mjs';
import { scrub } from './scrub.mjs';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const configOf = (servers) => parseConfig({ coreUrl: 'https://core.test', projects: [{ id: PROJECT, tokenEnv: 'T', servers }] });

function fakeCore(command) {
  const reports = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname.includes('/servers/access-grants')) return new Response(JSON.stringify({ grants: [] }), { status: 200 });
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ commands: [command] }), { status: 200 });
    if (u.pathname.endsWith('/claim')) return new Response(JSON.stringify({ ok: true, command, signature: 'ab'.repeat(32) }), { status: 200 });
    reports.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  return { fetch, reports };
}

const cmd = (over = {}) => ({
  id: '22222222-2222-4222-8222-222222222222',
  server: 'rke2',
  environment: 'stg',
  mode: 'immediate',
  action: 'exec',
  params: {},
  ...over,
});

const workload = (name, kind = 'Deployment') =>
  JSON.stringify({
    kind,
    metadata: { generation: 1 },
    spec: { replicas: 2, selector: { matchLabels: { app: 'shared' } }, template: { spec: { containers: [{ name: 'c', image: 'x:1' }] } } },
    status: { readyReplicas: 2 },
  });
const pod = (name, ownerKind, ownerName) => ({
  metadata: { name, ownerReferences: ownerKind ? [{ kind: ownerKind, name: ownerName }] : [] },
  status: { containerStatuses: [{ restartCount: 0 }] },
});
const PODS = {
  items: [
    pod('hub-api-7d9f-zzz', 'ReplicaSet', 'hub-api-7d9f'),
    pod('hub-api-7d9f-aaa', 'ReplicaSet', 'hub-api-7d9f'),
    // shares the label `app=shared` but belongs to another deployment, and one with no owner at all
    pod('hub-api-v2-5c8d-bbb', 'ReplicaSet', 'hub-api-v2-5c8d'),
    pod('catalog-api-1-xxx', 'ReplicaSet', 'catalog-api-1'),
    pod('orphan', null),
  ],
};

const k8s = (over = {}) => ({
  kind: 'k8s',
  environment: 'stg',
  namespace: 'default',
  kubeconfig: '/etc/forge-infra/rke2.kubeconfig',
  stateDir: join(tmpdir(), 'forge-infra-guard-state'),
  targets: ['deployment/hub-api', 'statefulset/hub-db', 'service/hub-svc', 'configmap/hub-cfg'],
  ...over,
});

/** A kubectl that answers gets of the workload and its pods, and records every argv it was given. */
function kubectl(log, { pods = PODS, w = workload('hub-api'), out = 'ok', code = 0 } = {}) {
  return async (file, args) => {
    log.push([file, ...args]);
    if (args.includes('pods') && args.includes('json')) return { code: 0, stdout: JSON.stringify(pods), stderr: '' };
    if (args.includes('get') && args.includes('json')) return { code: 0, stdout: w, stderr: '' };
    if (args.includes('exec') || args.includes('delete') || args.includes('scale') || args.includes('patch')) return { code, stdout: out, stderr: '' };
    return { code: 0, stdout: 'ok', stderr: '' };
  };
}

async function order(command, machine, run) {
  const core = fakeCore(command);
  const log = [];
  const agent = createAgent(configOf({ rke2: machine }), { env: { T: 'tok-secret-value' }, fetch: core.fetch, run: run(log) });
  await agent.tick();
  return { report: core.reports[0], log };
}
const mutating = (log) => log.filter((a) => ['exec', 'delete', 'scale', 'patch', 'set', 'restart', 'undo'].some((v) => a.includes(v)) && !a.includes('get'));

describe('pod-scoped acts reach only the pods a declared workload owns', () => {
  it('exec runs in the first pod the workload owns, with the machine’s kubeconfig, and scrubs the output', async () => {
    const { report, log } = await order(cmd({ params: { target: 'deployment/hub-api', command: ['env'] } }), k8s(), (l) => kubectl(l, { out: 'DB_PASSWORD=hunter2hunter2\nfine' }));
    const exec = log.find((a) => a.includes('exec'));
    expect(exec).toEqual(['kubectl', '--kubeconfig', '/etc/forge-infra/rke2.kubeconfig', '-n', 'default', 'exec', 'hub-api-7d9f-aaa', '-c', 'c', '--', 'env']);
    expect(report.ok).toBe(true);
    expect(report.result).toContain('fine');
    expect(report.result).not.toContain('hunter2');
  });

  it('refuses a pod name from the caller, naming the parameter, before any process starts', async () => {
    const { report, log } = await order(cmd({ params: { target: 'deployment/hub-api', command: ['id'], pod: 'catalog-api-1-xxx' } }), k8s(), kubectl);
    expect(report.ok).toBe(false);
    expect(report.result).toContain('AGENT_PARAM_UNKNOWN');
    expect(report.result).toContain('"pod"');
    expect(log).toEqual([]);
  });

  it('refuses another project’s service: a workload the machine did not list for this service', async () => {
    const { report, log } = await order(cmd({ service: 'hub', params: { target: 'deployment/catalog-api', command: ['id'] } }), k8s({ services: { hub: { targets: ['deployment/hub-api'] } } }), kubectl);
    expect(report.result).toContain('AGENT_TARGET_NOT_ALLOWED');
    expect(log).toEqual([]);
  });

  it('keeps pods that only share the selector’s label out of reach (owner reference)', async () => {
    const only = { items: [pod('hub-api-v2-5c8d-bbb', 'ReplicaSet', 'hub-api-v2-5c8d'), pod('orphan', null)] };
    const { report, log } = await order(cmd({ params: { target: 'deployment/hub-api', command: ['id'] } }), k8s(), (l) => kubectl(l, { pods: only }));
    expect(report.ok).toBe(false);
    expect(report.result).toContain('AGENT_NO_OWNED_POD');
    expect(mutating(log)).toEqual([]);
  });

  it('refuses a workload with no matchLabels selector instead of listing the namespace', async () => {
    const w = JSON.stringify({ metadata: {}, spec: { selector: { matchExpressions: [] }, template: { spec: { containers: [] } } } });
    const { report, log } = await order(cmd({ params: { target: 'deployment/hub-api', command: ['id'] } }), k8s(), (l) => kubectl(l, { w }));
    expect(report.result).toContain('AGENT_SELECTOR_EMPTY');
    expect(log.some((a) => a.includes('pods'))).toBe(false);
  });

  it('index picks the second owned pod, and an index past the owned pods is refused (boundary)', async () => {
    const second = await order(cmd({ params: { target: 'deployment/hub-api', command: ['id'], index: 1 } }), k8s(), kubectl);
    expect(second.log.find((a) => a.includes('exec'))).toContain('hub-api-7d9f-zzz');
    const past = await order(cmd({ params: { target: 'deployment/hub-api', command: ['id'], index: 2 } }), k8s(), kubectl);
    expect(past.report.result).toContain('AGENT_NO_OWNED_POD');
  });

  it('delete_pod deletes the owned pod and waits for the rollout; a pod from the caller is refused', async () => {
    const ok = await order(cmd({ action: 'delete_pod', params: { target: 'deployment/hub-api' } }), k8s(), kubectl);
    expect(ok.log.find((a) => a.includes('delete'))).toEqual(['kubectl', '--kubeconfig', '/etc/forge-infra/rke2.kubeconfig', '-n', 'default', 'delete', 'pod', 'hub-api-7d9f-aaa', '--wait=false']);
    const named = await order(cmd({ action: 'delete_pod', params: { target: 'deployment/hub-api', pod: 'catalog-api-1-xxx' } }), k8s(), kubectl);
    expect(named.report.result).toContain('AGENT_PARAM_UNKNOWN');
    expect(named.log).toEqual([]);
  });
});

describe('statefulset changes and deletes of deployments, services and configmaps need an approval', () => {
  const acts = [
    ['restart of a statefulset', { action: 'restart', params: { target: 'statefulset/hub-db' } }],
    ['set_command of a statefulset', { action: 'set_command', params: { target: 'statefulset/hub-db', command: ['x'] } }],
    ['scale of a statefulset', { action: 'scale', params: { target: 'statefulset/hub-db', replicas: 0 } }],
    ['delete of a statefulset', { action: 'delete', params: { target: 'statefulset/hub-db' } }],
    ['delete of a deployment', { action: 'delete', params: { target: 'deployment/hub-api' } }],
    ['delete of a service', { action: 'delete', params: { target: 'service/hub-svc' } }],
    ['delete of a configmap', { action: 'delete', params: { target: 'configmap/hub-cfg' } }],
  ];
  for (const [name, c] of acts) {
    for (const mode of ['immediate', 'auto', undefined]) {
      it(`refuses ${name} on a stg name that came ${mode ?? 'unmarked'}, running nothing`, async () => {
        const { report, log } = await order(cmd({ ...c, mode }), k8s(), kubectl);
        expect(report.ok).toBe(false);
        expect(report.result).toContain('AGENT_OWNER_APPROVAL_REQUIRED');
        expect(log).toEqual([]);
      });
    }
    it(`runs ${name} once it came approved`, async () => {
      const { report, log } = await order(cmd({ ...c, mode: 'approved' }), k8s(), (l) => kubectl(l, { w: workload('x', 'StatefulSet') }));
      expect(report.result).not.toContain('AGENT_OWNER_APPROVAL_REQUIRED');
      expect(mutating(log).length).toBeGreaterThan(0);
    });
  }

  it('does not hold what is not an owner act: scale of a deployment and restart of a deployment run at once (boundary)', async () => {
    const scale = await order(cmd({ action: 'scale', params: { target: 'deployment/hub-api', replicas: 3 } }), k8s(), kubectl);
    expect(scale.log.find((a) => a.includes('scale'))).toContain('--replicas=3');
    const restart = await order(cmd({ action: 'restart', params: { target: 'deployment/hub-api' } }), k8s(), kubectl);
    expect(restart.log.some((a) => a.includes('restart'))).toBe(true);
  });

  it('still refuses a delete of a name the machine did not list, approved or not', async () => {
    const { report, log } = await order(cmd({ action: 'delete', mode: 'approved', params: { target: 'deployment/catalog-api' } }), k8s(), kubectl);
    expect(report.result).toContain('AGENT_TARGET_NOT_ALLOWED');
    expect(log).toEqual([]);
  });
});

describe('direct key: the kubeconfig is machine data, read by kubectl only', () => {
  it('refuses a k8s machine with no kubeconfig path, naming the field, and does not fall back to an ambient one', () => {
    const { kubeconfig, ...bare } = k8s();
    expect(() => configOf({ rke2: bare })).toThrow(/\.kubeconfig.*absolute path/);
    expect(() => configOf({ rke2: { ...bare, kubeconfig: 'relative.cfg' } })).toThrow(/\.kubeconfig/);
  });

  it('scrubs kubeconfig material out of anything kubectl says', () => {
    const text = 'users:\n- user:\n    client-key-data: LS0tLS1CRUdJTiBSU0EgUFJJVkFURSBLRVk=\n    client-certificate-data: LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0=';
    const out = scrub(text);
    expect(out).not.toContain('LS0tLS1');
    expect(out).toContain('client-key-data: [filtered]');
  });
});

describe('a compose or plain docker host is scoped by compose project or label', () => {
  const LABELS = {
    'hub-api': { 'com.docker.compose.project': 'hub', 'com.docker.compose.service': 'api', 'com.docker.compose.project.working_dir': '/srv/hub', 'com.docker.compose.project.config_files': '/srv/hub/compose.yml', 'forge.project': 'hub' },
    'sso-api': { 'com.docker.compose.project': 'sso', 'forge.project': 'sso' },
  };
  const docker = (over = {}) => ({ kind: 'docker', environment: 'stg', targets: ['hub-api', 'sso-api'], scope: { composeProject: 'hub' }, ...over });
  const dockerRun = (log) => async (file, args) => {
    log.push([file, ...args]);
    if (args[0] === 'inspect' && args.includes('--format')) return { code: 0, stdout: JSON.stringify(LABELS[args.at(-1)] ?? {}), stderr: '' };
    if (args[0] === 'inspect') return { code: 0, stdout: JSON.stringify([{ State: { Status: 'running', Running: true, StartedAt: 't' }, RestartCount: 0, Image: 'sha256:abcdef0123456789abcdef', Config: { Image: 'hub:1' } }]), stderr: '' };
    return { code: 0, stdout: 'done', stderr: '' };
  };
  const dc = (action, params) => cmd({ server: 'rke2', action, params });

  it('restarts a container of its compose project', async () => {
    const { report, log } = await order(dc('restart', { target: 'hub-api' }), docker(), dockerRun);
    expect(report.ok).toBe(true);
    expect(log.some((a) => a[0] === 'docker' && a[1] === 'restart')).toBe(true);
  });

  for (const action of ['restart', 'logs', 'status', 'deploy']) {
    it(`refuses ${action} of another project’s container on the same host, before it is touched`, async () => {
      const { report, log } = await order(dc(action, { target: 'sso-api' }), docker(), dockerRun);
      expect(report.ok).toBe(false);
      expect(report.result).toContain('AGENT_TARGET_OUT_OF_SCOPE');
      expect(log.every((a) => a[1] === 'inspect')).toBe(true);
    });
  }

  it('scopes by label forge.project=<slug> as well', async () => {
    const mine = await order(dc('logs', { target: 'hub-api' }), docker({ scope: { label: 'forge.project=hub' } }), dockerRun);
    expect(mine.report.ok).toBe(true);
    const theirs = await order(dc('logs', { target: 'hub-api' }), docker({ scope: { label: 'forge.project=sso' } }), dockerRun);
    expect(theirs.report.result).toContain('AGENT_TARGET_OUT_OF_SCOPE');
  });

  it('deploy pulls and brings up the container’s compose service, with files taken from its own labels', async () => {
    const { report, log } = await order(dc('deploy', { target: 'hub-api' }), docker(), dockerRun);
    expect(report.ok).toBe(true);
    const base = ['docker', 'compose', '-p', 'hub', '--project-directory', '/srv/hub', '-f', '/srv/hub/compose.yml'];
    expect(log).toContainEqual([...base, 'pull', 'api']);
    expect(log).toContainEqual([...base, 'up', '-d', '--no-deps', 'api']);
  });

  it('deploy keeps the image it replaces under a retained tag before it pulls (BC-9)', async () => {
    const { report, log } = await order(dc('deploy', { target: 'hub-api' }), docker(), dockerRun);
    expect(report.ok).toBe(true);
    const keep = log.findIndex((a) => a[1] === 'tag');
    const pull = log.findIndex((a) => a.includes('pull'));
    expect(log[keep]).toEqual(['docker', 'tag', 'sha256:abcdef0123456789abcdef', 'forge-retained/hub-api:previous']);
    expect(keep).toBeGreaterThan(-1);
    expect(keep).toBeLessThan(pull);
    expect(report.after.kept).toEqual({ image: 'forge-retained/hub-api:previous', imageId: 'sha256:abcdef0123456789abcdef' });
  });

  it('deploy pulls nothing when the old image cannot be kept', async () => {
    const run = (log) => async (file, args) => (args[0] === 'tag' ? (log.push([file, ...args]), { code: 1, stdout: '', stderr: 'no space' }) : dockerRun(log)(file, args));
    const { report, log } = await order(dc('deploy', { target: 'hub-api' }), docker(), run);
    expect(report.ok).toBe(false);
    expect(report.result).toContain('as the rollback image');
    expect(log.some((a) => a.includes('pull'))).toBe(false);
  });

  describe('rollback runs the retained image', () => {
    const rollRun = (id, { stays = false } = {}) => (log) => {
      let up = false;
      return async (file, args) => {
        if (args[0] === 'image' && args[1] === 'inspect') return (log.push([file, ...args]), id ? { code: 0, stdout: `${id}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'No such image' });
        if (args.includes('up')) up = true;
        const out = await dockerRun(log)(file, args);
        if (up && !stays && args[0] === 'inspect' && !args.includes('--format')) return { ...out, stdout: out.stdout.replace('sha256:abcdef0123456789abcdef', id) };
        return out;
      };
    };
    it('ISS-2323: the record carries the image kept and the image running, read back', async () => {
      const { report } = await order(dc('rollback', { target: 'hub-api' }), docker(), rollRun('sha256:0000111122223333444455'));
      expect(report.before.imageId).toBe('sha256:abcdef0123456789abcdef');
      expect(report.after).toMatchObject({ imageId: 'sha256:0000111122223333444455', kept: { image: 'forge-retained/hub-api:previous', imageId: 'sha256:0000111122223333444455' } });
    });
    it('ISS-2323: a container that runs another image than the kept one fails by name, and the kept image stays kept', async () => {
      const { report, log } = await order(dc('rollback', { target: 'hub-api' }), docker(), rollRun('sha256:0000111122223333444455', { stays: true }));
      expect(report.ok).toBe(false);
      expect(report.result).toContain('AGENT_ROLLBACK_IMAGE_MISMATCH');
      expect(log.filter((a) => a[1] === 'tag' && a.at(-1) === 'forge-retained/hub-api:previous')).toEqual([]);
    });
    it('tags the retained image back as the started reference and brings the service up without pulling', async () => {
      const { report, log } = await order(dc('rollback', { target: 'hub-api' }), docker(), rollRun('sha256:0000111122223333444455'));
      expect(report.ok).toBe(true);
      expect(log).toContainEqual(['docker', 'tag', 'sha256:0000111122223333444455', 'hub:1']);
      const base = ['docker', 'compose', '-p', 'hub', '--project-directory', '/srv/hub', '-f', '/srv/hub/compose.yml'];
      expect(log).toContainEqual([...base, 'up', '-d', '--no-deps', '--pull', 'never', 'api']);
      expect(log.some((a) => a.includes('pull') && !a.includes('never'))).toBe(false);
    });
    it('is refused by name where nothing is retained, before any change', async () => {
      const { report, log } = await order(dc('rollback', { target: 'hub-api' }), docker(), rollRun(null));
      expect(report.ok).toBe(false);
      expect(report.result).toContain('AGENT_NO_RETAINED_IMAGE');
      expect(log.some((a) => a[1] === 'tag' || a.includes('up'))).toBe(false);
    });
    it('is refused where the container already runs the retained image', async () => {
      const { report } = await order(dc('rollback', { target: 'hub-api' }), docker(), rollRun('sha256:abcdef0123456789abcdef'));
      expect(report.result).toContain('AGENT_NOTHING_TO_ROLL_BACK');
    });
    it('is refused on another project container and on an unscoped machine', async () => {
      const other = await order(dc('rollback', { target: 'sso-api' }), docker(), rollRun('sha256:0000111122223333444455'));
      expect(other.report.result).toContain('AGENT_TARGET_OUT_OF_SCOPE');
      const bare = await order(dc('rollback', { target: 'hub-api' }), docker({ scope: undefined }), rollRun('sha256:00'));
      expect(bare.report.result).toContain('AGENT_ACTION_UNSUPPORTED');
    });
  });

  it('exec runs an argv in an in-scope container only', async () => {
    const ok = await order(dc('exec', { target: 'hub-api', command: ['ls', '/'] }), docker(), dockerRun);
    expect(ok.log).toContainEqual(['docker', 'exec', 'hub-api', 'ls', '/']);
    const out = await order(dc('exec', { target: 'sso-api', command: ['ls'] }), docker(), dockerRun);
    expect(out.report.result).toContain('AGENT_TARGET_OUT_OF_SCOPE');
    expect(out.log.some((a) => a[1] === 'exec')).toBe(false);
  });

  it('keeps deploy unsupported on a docker machine with no scope', async () => {
    const { report } = await order(dc('deploy', { target: 'hub-api' }), docker({ scope: undefined }), dockerRun);
    expect(report.result).toContain('AGENT_ACTION_UNSUPPORTED');
  });

  it('takes direct_key and in_cluster modes and refuses another mode, a kubeconfig on in_cluster, and a mode on any other kind by name', () => {
    expect(() => configOf({ rke2: k8s({ mode: 'direct_key' }) })).not.toThrow();
    const { kubeconfig, ...bare } = k8s({ mode: 'in_cluster' });
    expect(() => configOf({ rke2: bare })).not.toThrow();
    expect(() => configOf({ rke2: { ...bare, kubeconfig } })).toThrow(/in_cluster machine.*takes no kubeconfig/);
    expect(() => configOf({ rke2: k8s({ mode: 'in_cluster' }) })).toThrow(/takes no kubeconfig/);
    expect(() => configOf({ rke2: k8s({ mode: 'tunnel' }) })).toThrow(/direct_key/);
    expect(() => configOf({ rke2: docker({ mode: 'direct_key' }) })).toThrow(/only a k8s machine declares a mode/);
  });

  it('refuses a malformed scope, and a scope on a kind that has none', () => {
    expect(() => configOf({ rke2: docker({ scope: { label: 'team=hub' } }) })).toThrow(/scope\.label/);
    expect(() => configOf({ rke2: docker({ scope: { composeProject: 'a', label: 'forge.project=a' } }) })).toThrow(/scope/);
    expect(() => configOf({ rke2: k8s({ scope: { composeProject: 'a' } }) })).toThrow(/only a docker machine/);
  });
});
