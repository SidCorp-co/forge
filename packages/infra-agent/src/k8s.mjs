// The Kubernetes executor (ISS-1847, REQ-126 BC-4, BC-5, BC-9, BC-12): named commands against the
// workloads the machine's operator listed, in the namespace and cluster its config names. Each is
// one `kubectl` argv; a parameter can never name another namespace or cluster.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupDb } from './backup.mjs';
import { dataRead } from './data-reads.mjs';
import { childEnv } from './exec.mjs';
import { ownedPodNames, podAt, requireOwnerApproval } from './k8s-guard.mjs';
import { AgentRefusal, envChangeOf, paramsOf, SECRET_NAME, targetAllowed } from './params.mjs';
import { describeTemplate, keptOf, mismatchOf, recordedSpec, recordSpec } from './rollback-record.mjs';
import { tailChars, tailMarked } from './scrub.mjs';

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

/** The image id each container's pods run, where every serving pod that reports one agrees. */
function runningImageIds(pods) {
  const seen = new Map();
  for (const s of pods.flatMap((pod) => pod.status?.containerStatuses ?? [])) {
    if (!s.name || !s.imageID) continue;
    const id = s.imageID.replace(/^[a-z-]+:\/\//, '');
    seen.set(s.name, (seen.get(s.name) ?? new Set()).add(id));
  }
  return Object.fromEntries([...seen].filter(([, ids]) => ids.size === 1).map(([name, ids]) => [name, [...ids][0]]));
}

/** The workload as the ledger reads it: replicas, image per container, and the restart count of the pods serving it now, from its own selector (BC-12). */
async function snapshot(ctx, target) {
  const w = await json(ctx, ['get', target], `get ${target}`);
  const sel = selectorOf(w);
  const pods = sel ? await json(ctx, ['get', 'pods', '-l', sel], `get pods of ${target}`) : { items: [] };
  const serving = pods.items.filter((pod) => !pod.metadata?.deletionTimestamp);
  const restarts = serving.reduce(
    (n, pod) => n + (pod.status?.containerStatuses ?? []).reduce((m, c) => m + (c.restartCount ?? 0), 0),
    0,
  );
  const containers = w.spec?.template?.spec?.containers ?? [];
  return {
    snapshot: {
      replicas: w.spec?.replicas ?? null,
      ready: w.status?.readyReplicas ?? 0,
      restarts,
      pods: serving.length,
      images: Object.fromEntries(containers.map((c) => [c.name, c.image])),
      imageIds: runningImageIds(serving),
      commands: Object.fromEntries(containers.map((c) => [c.name, c.command ?? null])),
      generation: w.metadata?.generation ?? null,
    },
    containers,
    template: w.spec?.template,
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


/**
 * Waits for the rollout a change started and reports it. `r` is the kubectl result of the change: a
 * failed one says what failed first and does not wait for a rollout nothing started, and a rollout
 * that did not finish says so before what was asked for; the success sentence is only for success.
 */
async function rolled(ctx, target, before, r, say, what) {
  const changed = r.code === 0;
  const wait = changed ? await kubectl(ctx, ['rollout', 'status', target, ROLLOUT_WAIT], { timeoutMs: 200_000 }) : null;
  const after = (await snapshot(ctx, target)).snapshot;
  const done = changed && wait.code === 0;
  let result;
  if (!changed) result = `FAILED: ${what} of ${target} exited ${r.code}: ${r.stderr.trim()} (asked: ${say})`;
  else if (!done) result = `FAILED: the rollout of ${target} did not finish: ${(wait.stderr || wait.stdout).trim()} (${say})`;
  else result = `${say}; rollout complete. Restarts of the ${before.pods ?? 'unread'} pods that served before: ${before.restarts}. Restarts of the ${after.pods} pods serving now: ${after.restarts}`;
  return { ok: done, before, after, result };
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
  data_read: (ctx) =>
    dataRead(ctx, {
      podsOf,
      exec: (pod, container, argv) => kubectl(ctx, ['exec', pod, '-c', container, '--', ...argv], { timeoutMs: 30_000 }),
    }),
  async restart(ctx) {
    const p = paramsOf('restart', ctx.params, W);
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const { snapshot: before } = await snapshot(ctx, p.target);
    const r = await kubectl(ctx, ['rollout', 'restart', p.target]);
    return rolled(ctx, p.target, before, r, `${p.target} restarted`, 'kubectl rollout restart');
  },
  async set_env(ctx) {
    const p = paramsOf('set_env', ctx.params, { ...W, env: ['env', false], unset: ['unset', false], container: ['name', false] });
    const change = envChangeOf(p);
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const found = await snapshot(ctx, p.target);
    const container = containerOf(found, p.container, p.target);
    const undoRecord = recordSpec(ctx, p.target, found.template, found.snapshot.imageIds);
    const r = await kubectl(ctx, [
      'set', 'env', p.target, '-c', container, ...Object.entries(change.set).map(([k, v]) => `${k}=${v}`), ...change.unset.map((k) => `${k}-`),
    ]);
    const shown = (names) => names.filter((n) => !SECRET_NAME.test(n)).join(', ');
    const said = [
      Object.keys(change.set).length ? `env set: ${shown(Object.keys(change.set))}` : '',
      change.unset.length ? `${change.unset.length} unset: ${shown(change.unset)}` : '',
    ].filter(Boolean).join('; ');
    if (r.code !== 0) undoRecord();
    return rolled(ctx, p.target, found.snapshot, r, `${container} ${said}`, 'kubectl set env');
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
    const undoRecord = recordSpec(ctx, p.target, found.template, found.snapshot.imageIds);
    const r = await kubectl(ctx, ['patch', p.target, '--type=json', '-p', patch]);
    if (r.code !== 0) undoRecord();
    return rolled(ctx, p.target, found.snapshot, r, `${container} command set to ${JSON.stringify(p.command)}`, 'kubectl patch');
  },
  async deploy(ctx) {
    const p = paramsOf('deploy', ctx.params, { ...W, image: ['image', true], container: ['name', false] });
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const found = await snapshot(ctx, p.target);
    const container = containerOf(found, p.container, p.target);
    const undoRecord = recordSpec(ctx, p.target, found.template, found.snapshot.imageIds);
    const r = await kubectl(ctx, ['set', 'image', p.target, `${container}=${p.image}`]);
    if (r.code !== 0) undoRecord();
    return rolled(ctx, p.target, found.snapshot, r, `${container} image set to ${p.image}`, 'kubectl set image');
  },
  async rollback(ctx) {
    const p = paramsOf('rollback', ctx.params, W);
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'patch', p.target);
    const record = recordedSpec(ctx, p.target);
    const found = await snapshot(ctx, p.target);
    // The replacement goes in through a file of its own, so an env value of the recorded template is
    // never in an argv. Not /dev/stdin: a child spawned with a piped stdin hands kubectl a socket, which
    // it cannot open (ENXIO). The directory is unique and 0700, the file 0600, both gone on any exit,
    // and nothing here prints the body.
    const kept = keptOf(record);
    const patch = JSON.stringify([{ op: 'replace', path: '/spec/template', value: kept.template }]);
    const dir = mkdtempSync(join(tmpdir(), 'forge-infra-patch-'));
    let r;
    try {
      const file = join(dir, 'patch.json');
      writeFileSync(file, patch, { mode: 0o600 });
      r = await kubectl(ctx, ['patch', p.target, '--type=json', `--patch-file=${file}`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The spec this replaces becomes the record, so a second rollback goes forward again.
    if (r.code === 0 && found.template) recordSpec(ctx, p.target, found.template, found.snapshot.imageIds);
    const tagOnly = kept.byTagOnly.length ? `; kept by tag only: ${kept.byTagOnly.join(', ')}` : '';
    const out = await rolled(ctx, p.target, found.snapshot, r, `${p.target} rolled back to the spec recorded ${record.recordedAt} (${describeTemplate(kept.template)}${tagOnly})`, 'kubectl patch');
    const after = { ...out.after, kept: { images: kept.images, recordedAt: record.recordedAt, byTagOnly: kept.byTagOnly } };
    const off = out.ok ? mismatchOf(kept, out.after.imageIds) : null;
    return off ? { ...out, ok: false, after, result: `AGENT_ROLLBACK_IMAGE_MISMATCH: ${off}; the rollback is not recorded as done. ${out.result}` } : { ...out, after };
  },
  async scale(ctx) {
    const p = paramsOf('scale', ctx.params, { ...W, replicas: ['replicas', true] });
    targetAllowed(ctx.server, p.target);
    requireOwnerApproval(ctx, 'scale', p.target);
    if (p.target.startsWith('daemonset/')) throw new AgentRefusal('AGENT_PARAM_INVALID', `scale takes a deployment or statefulset, not ${p.target}`);
    const { snapshot: before } = await snapshot(ctx, p.target);
    const r = await kubectl(ctx, ['scale', p.target, `--replicas=${p.replicas}`]);
    return rolled(ctx, p.target, before, r, `${p.target} scaled to ${p.replicas}`, 'kubectl scale');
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
    const container = containerOf(await snapshot(ctx, p.target), p.container, p.target);
    const r = await kubectl(ctx, ['exec', pod, '-c', container, '--', ...p.command], { timeoutMs: 120_000 });
    const out = tailMarked(`${r.stdout}${r.stderr}`.trim() || '(no output)', 3800);
    return { ok: r.code === 0 && !r.timedOut, result: r.code === 0 ? out : `exec in ${pod} exited ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${out}` };
  },
  async delete_pod(ctx) {
    const p = paramsOf('delete_pod', ctx.params, { ...W, index: ['index', false] });
    targetAllowed(ctx.server, p.target);
    const pod = podAt(p.target, await podsOf(ctx, p.target), p.index ?? 0);
    const { snapshot: before } = await snapshot(ctx, p.target);
    const r = await kubectl(ctx, ['delete', 'pod', pod, '--wait=false']);
    return rolled(ctx, p.target, before, r, `pod ${pod} of ${p.target} deleted`, 'kubectl delete pod');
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
