// The Kubernetes executor (ISS-1847, REQ-126 BC-4, BC-5, BC-9, BC-12): named commands against the
// workloads the machine's operator listed, in the namespace and cluster its config names. Each is
// one `kubectl` argv; a parameter can never name another namespace or cluster.

import { backupDb } from './backup.mjs';
import { childEnv } from './exec.mjs';
import { ownedPodNames, podAt, requireOwnerApproval } from './k8s-guard.mjs';
import { AgentRefusal, envChangeOf, paramsOf, SECRET_NAME, targetAllowed } from './params.mjs';
import { tailChars } from './scrub.mjs';

const W = { target: ['workload', true] };
const ROLLOUT_WAIT = '--timeout=180s';

// direct_key: the machine's kubeconfig is a file on this host (config.mjs holds its path next to the
// namespace); kubectl reads it, nothing here opens it, prints it or sends it to core.
//
// in_cluster: the agent runs as a pod and kubectl reaches the API with the pod's service account.
// Nothing is read from a kubeconfig: HOME is pointed at nowhere so no ambient ~/.kube/config can
// answer, and a pod that is not in a cluster is refused by name rather than falling to one.
const IN_CLUSTER_HOME = '/nonexistent-forge-infra';

function base(server, env = process.env) {
  if (server.mode === 'in_cluster') {
    const host = env.KUBERNETES_SERVICE_HOST;
    const port = env.KUBERNETES_SERVICE_PORT;
    if (!host || !port) {
      throw new AgentRefusal('AGENT_NOT_IN_CLUSTER', `${server.name} is declared in_cluster but this agent is not running in a pod (KUBERNETES_SERVICE_HOST and KUBERNETES_SERVICE_PORT are not set); it will not fall back to a kubeconfig`);
    }
    return {
      file: 'kubectl',
      args: ['-n', server.namespace],
      env: childEnv({ HOME: IN_CLUSTER_HOME, KUBERNETES_SERVICE_HOST: host, KUBERNETES_SERVICE_PORT: port }),
    };
  }
  const args = ['--kubeconfig', server.kubeconfig];
  if (server.context) args.push('--context', server.context);
  args.push('-n', server.namespace);
  return { file: 'kubectl', args, env: childEnv() };
}

export async function kubectl(ctx, args, opts = {}) {
  const b = base(ctx.server, ctx.env);
  return ctx.run(b.file, [...b.args, ...args], { env: b.env, ...opts });
}

async function json(ctx, args, what) {
  const r = await kubectl(ctx, [...args, '-o', 'json']);
  if (r.code !== 0) throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `kubectl ${what} exited ${r.code}: ${r.stderr.trim()}`);
  return JSON.parse(r.stdout);
}

const selectorOf = (w) =>
  Object.entries(w.spec?.selector?.matchLabels ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join(',');

/** The pods the workload owns, resolved from its own selector, never from a name the caller gave. */
export async function podsOf(ctx, target) {
  const w = await json(ctx, ['get', target], `get ${target}`);
  const sel = selectorOf(w);
  if (!sel) {
    throw new AgentRefusal('AGENT_SELECTOR_EMPTY', `${target} has no matchLabels selector, so the pods it owns cannot be told from the namespace's others`);
  }
  return ownedPodNames(target, await json(ctx, ['get', 'pods', '-l', sel], `get pods of ${target}`));
}

/** The workload as the ledger reads it: replicas, image per container, and the pods' restart count (BC-12). */
async function snapshot(ctx, target) {
  const w = await json(ctx, ['get', target], `get ${target}`);
  const sel = selectorOf(w);
  const pods = sel ? await json(ctx, ['get', 'pods', '-l', sel], `get pods of ${target}`) : { items: [] };
  const restarts = pods.items.reduce(
    (n, pod) => n + (pod.status?.containerStatuses ?? []).reduce((m, c) => m + (c.restartCount ?? 0), 0),
    0,
  );
  const containers = w.spec?.template?.spec?.containers ?? [];
  return {
    snapshot: {
      replicas: w.spec?.replicas ?? null,
      ready: w.status?.readyReplicas ?? 0,
      restarts,
      images: Object.fromEntries(containers.map((c) => [c.name, c.image])),
      commands: Object.fromEntries(containers.map((c) => [c.name, c.command ?? null])),
      generation: w.metadata?.generation ?? null,
    },
    containers,
  };
}

const containerOf = (found, wanted, target) => {
  const names = found.containers.map((c) => c.name);
  const name = wanted ?? (names.length === 1 ? names[0] : null);
  if (!name || !names.includes(name)) {
    throw new AgentRefusal(
      'AGENT_PARAM_INVALID',
      `${target} has containers ${names.join(', ')}; the command names one of them as "container"`,
    );
  }
  return name;
};


async function rolled(ctx, target, before, ok, say) {
  const wait = await kubectl(ctx, ['rollout', 'status', target, ROLLOUT_WAIT], { timeoutMs: 200_000 });
  const after = (await snapshot(ctx, target)).snapshot;
  const done = ok && wait.code === 0;
  return {
    ok: done,
    before,
    after,
    result: done
      ? `${say}; rollout complete, restarts ${before.restarts} -> ${after.restarts}`
      : `${say}; the rollout did not finish: ${(wait.stderr || wait.stdout).trim()}`,
  };
}

export const k8sActions = {
  async status(ctx) {
    const p = paramsOf('status', ctx.params, W);
    const { snapshot: s } = await snapshot(ctx, targetAllowed(ctx.server, p.target));
    return { ok: true, after: s, result: `${p.target}: ${s.ready}/${s.replicas} ready, ${s.restarts} restarts` };
  },
  async logs(ctx) {
    const p = paramsOf('logs', ctx.params, { ...W, tail: ['tail', false], since: ['since', false] });
    targetAllowed(ctx.server, p.target);
    const r = await kubectl(ctx, ['logs', p.target, '--all-containers', '--tail', String(p.tail ?? 100), ...(p.since ? ['--since', p.since] : [])]);
    if (r.code !== 0) throw new AgentRefusal('AGENT_COMMAND_FAILED', `kubectl logs exited ${r.code}: ${r.stderr.trim()}`);
    return { ok: true, result: tailChars(r.stdout.trim() || '(no log lines)', 3800) };
  },
  async events(ctx) {
    const p = paramsOf('events', ctx.params, W);
    targetAllowed(ctx.server, p.target);
    const r = await kubectl(ctx, [
      'get', 'events', '--sort-by=.lastTimestamp', '--field-selector', `involvedObject.name=${p.target.split('/')[1]}`,
    ]);
    if (r.code !== 0) throw new AgentRefusal('AGENT_COMMAND_FAILED', `kubectl get events exited ${r.code}: ${r.stderr.trim()}`);
    return { ok: true, result: tailChars(r.stdout.trim() || '(no events)', 3800) };
  },
  async metrics(ctx) {
    const p = paramsOf('metrics', ctx.params, W);
    targetAllowed(ctx.server, p.target);
    const w = await json(ctx, ['get', p.target], `get ${p.target}`);
    const r = await kubectl(ctx, ['top', 'pod', '-l', selectorOf(w), '--no-headers']);
    if (r.code !== 0) throw new AgentRefusal('AGENT_COMMAND_FAILED', `kubectl top exited ${r.code}: ${r.stderr.trim()}`);
    return { ok: true, result: r.stdout.trim() || '(no pods)' };
  },
  async restart(ctx) {
    const p = paramsOf('restart', ctx.params, W);
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const { snapshot: before } = await snapshot(ctx, p.target);
    const r = await kubectl(ctx, ['rollout', 'restart', p.target]);
    return rolled(ctx, p.target, before, r.code === 0, `${p.target} restarted${r.code === 0 ? '' : `: ${r.stderr.trim()}`}`);
  },
  async set_env(ctx) {
    const p = paramsOf('set_env', ctx.params, { ...W, env: ['env', false], unset: ['unset', false], container: ['name', false] });
    const change = envChangeOf(p);
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const found = await snapshot(ctx, p.target);
    const container = containerOf(found, p.container, p.target);
    const r = await kubectl(ctx, [
      'set', 'env', p.target, '-c', container, ...Object.entries(change.set).map(([k, v]) => `${k}=${v}`), ...change.unset.map((k) => `${k}-`),
    ]);
    const shown = (names) => names.filter((n) => !SECRET_NAME.test(n)).join(', ');
    const said = [
      Object.keys(change.set).length ? `env set: ${shown(Object.keys(change.set))}` : '',
      change.unset.length ? `${change.unset.length} unset: ${shown(change.unset)}` : '',
    ].filter(Boolean).join('; ');
    return rolled(ctx, p.target, found.snapshot, r.code === 0, `${container} ${said}${r.code === 0 ? '' : ` (${r.stderr.trim()})`}`);
  },
  async set_command(ctx) {
    const p = paramsOf('set_command', ctx.params, { ...W, command: ['argv', true], container: ['name', false] });
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const found = await snapshot(ctx, p.target);
    const container = containerOf(found, p.container, p.target);
    const index = found.containers.findIndex((c) => c.name === container);
    const patch = JSON.stringify([
      { op: 'add', path: `/spec/template/spec/containers/${index}/command`, value: p.command },
    ]);
    const r = await kubectl(ctx, ['patch', p.target, '--type=json', '-p', patch]);
    return rolled(ctx, p.target, found.snapshot, r.code === 0, `${container} command set to ${JSON.stringify(p.command)}${r.code === 0 ? '' : ` (${r.stderr.trim()})`}`);
  },
  async deploy(ctx) {
    const p = paramsOf('deploy', ctx.params, { ...W, image: ['image', true], container: ['name', false] });
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const found = await snapshot(ctx, p.target);
    const container = containerOf(found, p.container, p.target);
    const r = await kubectl(ctx, ['set', 'image', p.target, `${container}=${p.image}`]);
    return rolled(ctx, p.target, found.snapshot, r.code === 0, `${container} image set to ${p.image}${r.code === 0 ? '' : ` (${r.stderr.trim()})`}`);
  },
  async rollback(ctx) {
    const p = paramsOf('rollback', ctx.params, W);
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const { snapshot: before } = await snapshot(ctx, p.target);
    const r = await kubectl(ctx, ['rollout', 'undo', p.target]);
    return rolled(ctx, p.target, before, r.code === 0, `${p.target} rolled back to the image kubernetes kept${r.code === 0 ? '' : `: ${r.stderr.trim()}`}`);
  },
  async scale(ctx) {
    const p = paramsOf('scale', ctx.params, { ...W, replicas: ['replicas', true] });
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'scale', p.target);
    if (p.target.startsWith('daemonset/')) throw new AgentRefusal('AGENT_PARAM_INVALID', `scale takes a deployment or statefulset, not ${p.target}`);
    const { snapshot: before } = await snapshot(ctx, p.target);
    const r = await kubectl(ctx, ['scale', p.target, `--replicas=${p.replicas}`]);
    return rolled(ctx, p.target, before, r.code === 0, `${p.target} scaled to ${p.replicas}${r.code === 0 ? '' : `: ${r.stderr.trim()}`}`);
  },
  async delete(ctx) {
    const p = paramsOf('delete', ctx.params, { target: ['k8sObject', true] });
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'delete', p.target);
    const r = await kubectl(ctx, ['delete', p.target, '--wait=true', '--timeout=60s'], { timeoutMs: 90_000 });
    if (r.code !== 0) return { ok: false, result: `kubectl delete ${p.target} exited ${r.code}: ${r.stderr.trim()}` };
    return { ok: true, result: `${p.target} deleted` };
  },
  async exec(ctx) {
    const p = paramsOf('exec', ctx.params, { ...W, command: ['argv', true], container: ['name', false], index: ['index', false] });
    targetAllowed(ctx.server, p.target);
    const pod = podAt(p.target, await podsOf(ctx, p.target), p.index ?? 0);
    const r = await kubectl(ctx, ['exec', pod, ...(p.container ? ['-c', p.container] : []), '--', ...p.command], { timeoutMs: 120_000 });
    const out = tailChars(`${r.stdout}${r.stderr}`.trim() || '(no output)', 3800);
    return { ok: r.code === 0 && !r.timedOut, result: r.code === 0 ? out : `exec in ${pod} exited ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${out}` };
  },
  async delete_pod(ctx) {
    const p = paramsOf('delete_pod', ctx.params, { ...W, index: ['index', false] });
    targetAllowed(ctx.server, p.target);
    const pod = podAt(p.target, await podsOf(ctx, p.target), p.index ?? 0);
    const { snapshot: before } = await snapshot(ctx, p.target);
    const r = await kubectl(ctx, ['delete', 'pod', pod, '--wait=false']);
    return rolled(ctx, p.target, before, r.code === 0, `pod ${pod} of ${p.target} deleted${r.code === 0 ? '' : `: ${r.stderr.trim()}`}`);
  },
  backup_db(ctx) {
    const b = base(ctx.server, ctx.env);
    const target = paramsOf('backup_db', ctx.params, { target: ['workload', true], db: ['name', true], user: ['name', false] }).target;
    return backupDb(ctx, {
      exec: { file: b.file, env: b.env, args: [...b.args, 'exec', target, '--'] },
      execStdin: { file: b.file, env: b.env, args: [...b.args, 'exec', '-i', target, '--'] },
    });
  },
};
