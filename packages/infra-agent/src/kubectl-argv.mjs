// A free-form kubectl argv for a scoped shell or kubectl session (ISS-1847, REQ-126), held to the same
// two guards as the named k8s commands (k8s-guard.mjs) and refused by name where it cannot be
// classified. The agent never forwards a caller's argv as it came: it parses it into one verb on one
// object, checks the object, rewrites it with the agent's own kubeconfig and namespace in front, and
// refuses everything it does not recognise.
//
//  - A flag that could leave the namespace, the cluster or the declared services (-n, --context,
//    --kubeconfig, --server, --token, --as, -A, -l, -f, ...) is not on any verb's list: refused.
//  - Only the kinds the config can declare (deployment, statefulset, daemonset, service, configmap) and
//    pods are known. A secret, a namespace, a node, `all`, a comma list is refused by kind.
//  - An object must be named and be one the machine (or the command's service) declared. A pod is
//    reachable only if a declared workload owns it (owner reference), and a workload given to exec,
//    attach, port-forward or logs is rewritten to the pod it owns, never to the one kubectl would pick.
//  - patch, scale, rollout restart/undo, set, delete follow requireOwnerApproval: a statefulset change
//    and a delete of a deployment, service or configmap runs only on a command marked `approved`.

import { podAt, requireOwnerApproval } from './k8s-guard.mjs';
import { kubectl, podsOf } from './k8s.mjs';
import { AgentRefusal, targetAllowed } from './params.mjs';
import { tailMarked } from './scrub.mjs';

const KINDS = {
  deployment: 'deployment', deployments: 'deployment', deploy: 'deployment',
  statefulset: 'statefulset', statefulsets: 'statefulset', sts: 'statefulset',
  daemonset: 'daemonset', daemonsets: 'daemonset', ds: 'daemonset',
  service: 'service', services: 'service', svc: 'service',
  configmap: 'configmap', configmaps: 'configmap', cm: 'configmap',
  pod: 'pod', pods: 'pod', po: 'pod',
};
const NAME = /^[a-z0-9][a-z0-9.-]{0,252}$/;
const WORKLOADS = ['deployment', 'statefulset', 'daemonset'];
const OUTPUTS = /^(json|yaml|wide|name)$/;

// Flags per verb: `v` takes a value (`--f=x` or `--f x`, checked by the pattern), `b` is a bare switch.
const FLAGS = {
  get: { '-o': ['v', OUTPUTS], '--output': ['v', OUTPUTS], '--show-labels': ['b'] },
  describe: {},
  logs: {
    '-c': ['v', NAME], '--container': ['v', NAME], '--tail': ['v', /^[0-9]{1,3}$/], '--since': ['v', /^[1-9][0-9]{0,3}[smhd]$/],
    '--previous': ['b'], '-p': ['b'], '--all-containers': ['b'], '--timestamps': ['b'],
  },
  top: {},
  exec: { '-c': ['v', NAME], '--container': ['v', NAME], '-i': ['b'], '-t': ['b'], '-it': ['b'], '-ti': ['b'], '--stdin': ['b'], '--tty': ['b'] },
  attach: { '-c': ['v', NAME], '--container': ['v', NAME], '-i': ['b'], '-t': ['b'], '-it': ['b'], '-ti': ['b'], '--stdin': ['b'], '--tty': ['b'] },
  'port-forward': {},
  delete: { '--wait': ['v', /^(true|false)$/], '--timeout': ['v', /^[1-9][0-9]{0,2}s$/] },
  scale: { '--replicas': ['v', /^([0-9]|[1-4][0-9]|50)$/] },
  patch: { '--type': ['v', /^(json|merge|strategic)$/], '-p': ['v', /^[\s\S]{1,4000}$/], '--patch': ['v', /^[\s\S]{1,4000}$/] },
  'rollout:status': { '--timeout': ['v', /^[1-9][0-9]{0,2}s$/] },
  'rollout:history': {},
  'rollout:restart': {},
  'rollout:undo': { '--to-revision': ['v', /^[0-9]{1,6}$/] },
  'set:image': {},
  'set:env': {},
};

const refuse = (code, detail) => new AgentRefusal(code, detail);

function kindOf(word, verb) {
  const kind = KINDS[word];
  if (!kind) {
    throw refuse('AGENT_KUBECTL_KIND_UNKNOWN', `${verb} on "${word}": the agent classifies only ${[...new Set(Object.values(KINDS))].join(', ')}; any other kind (a secret, a namespace, "all") is refused`);
  }
  return kind;
}

/** `kind/name` or `kind name` for one object; returns [kind, name] and how many words it used. */
function objectOf(verb, words) {
  const first = words[0];
  if (first === undefined) throw refuse('AGENT_KUBECTL_NAME_REQUIRED', `${verb} needs one object, as kind/name`);
  let kind;
  let name;
  let used = 1;
  if (first.includes('/')) {
    const [k, ...rest] = first.split('/');
    kind = kindOf(k, verb);
    name = rest.join('/');
  } else {
    if (first.includes(',')) throw refuse('AGENT_KUBECTL_KIND_UNKNOWN', `${verb} on a list of kinds ("${first}") is refused; name one kind and one object`);
    kind = kindOf(first, verb);
    name = words[1];
    used = 2;
  }
  if (!name) throw refuse('AGENT_KUBECTL_NAME_REQUIRED', `${verb} ${kind} needs the object's name; listing a whole kind would show other projects' objects`);
  if (!NAME.test(name)) throw refuse('AGENT_KUBECTL_NAME_INVALID', `${verb} ${kind}: "${name}" is not a single lower-case object name (no list, wildcard or selector)`);
  return { kind, name, used };
}

/** Splits an argv after the verb into flags (checked against the verb's table) and bare words. */
function split(table, rest, verb) {
  const flags = [];
  const words = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('-')) {
      words.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const spec = table[flag];
    if (!spec) {
      throw refuse('AGENT_KUBECTL_FLAG_REFUSED', `${verb} does not take ${flag}: a flag that is not on the agent's list for ${verb} could widen the call past the declared services (namespace, cluster, selector, file or credential flags are never on it)`);
    }
    if (spec[0] === 'b') {
      if (eq > 0) throw refuse('AGENT_KUBECTL_FLAG_REFUSED', `${flag} takes no value`);
      flags.push(arg);
      continue;
    }
    const value = eq > 0 ? arg.slice(eq + 1) : rest[(i += 1)];
    if (value === undefined || !spec[1].test(value)) throw refuse('AGENT_KUBECTL_FLAG_REFUSED', `${flag} on ${verb} has no valid value`);
    flags.push(eq > 0 ? arg : flag, ...(eq > 0 ? [] : [value]));
  }
  return { flags, words };
}

/** Whether a name is a pod some declared workload of this machine owns (owner reference, from the workload's own selector). */
async function ownedPod(ctx, name) {
  for (const target of ctx.server.targets.filter((t) => WORKLOADS.includes(t.split('/')[0]))) {
    try {
      if ((await podsOf(ctx, target)).includes(name)) return true;
    } catch (e) {
      if (!(e instanceof AgentRefusal)) throw e;
    }
  }
  return false;
}

const POD_VERBS = ['exec', 'attach', 'port-forward', 'logs', 'top'];
const PAIR = { 'set:image': /^[a-z0-9][a-z0-9_.-]{0,62}=[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,255}$/, 'set:env': /^[A-Za-z_][A-Za-z0-9_]{0,127}(=[^\0]{0,2000}|-)$/ };

/**
 * One kubectl argv, classified: the verb, the object, and the argv the agent will actually run (after
 * its own --kubeconfig and -n). A refusal names the rule; nothing has run when it throws.
 */
export async function classifyKubectl(ctx, argvIn) {
  if (!Array.isArray(argvIn) || argvIn.length === 0 || argvIn.length > 40 || !argvIn.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 4000)) {
    throw refuse('AGENT_KUBECTL_ARGV_INVALID', 'a kubectl session line is a list of 1 to 40 non-empty strings');
  }
  const argv = argvIn[0] === 'kubectl' ? argvIn.slice(1) : argvIn;
  const verb = argv[0];
  if (verb === undefined || verb.startsWith('-')) {
    throw refuse('AGENT_KUBECTL_FLAG_REFUSED', `${verb ?? '(nothing)'} before the verb: global flags (-n, --context, --kubeconfig, --server, --as ...) are the agent's own and are never taken from a caller`);
  }
  const sub = verb === 'rollout' || verb === 'set' ? argv[1] : undefined;
  const key = sub === undefined ? verb : `${verb}:${sub}`;
  const table = FLAGS[key];
  if (!table) {
    throw refuse('AGENT_KUBECTL_VERB_UNKNOWN', `${key.replace(':', ' ')} is not a kubectl act the agent can classify; it runs get, describe, logs, top, exec, attach, port-forward, delete, scale, patch, rollout status|history|restart|undo and set image|env, on the declared services only`);
  }
  let rest = argv.slice(sub === undefined ? 1 : 2);
  let command;
  if (verb === 'exec') {
    const at = rest.indexOf('--');
    if (at < 0 || at === rest.length - 1) throw refuse('AGENT_KUBECTL_ARGS_UNKNOWN', 'exec needs the command after "--"');
    command = rest.slice(at + 1);
    rest = rest.slice(0, at);
  }
  const { flags, words } = split(table, rest, key);
  const { kind, name, used } = objectOf(key, words);
  const extra = words.slice(used);
  if (key === 'port-forward' ? !(extra.length > 0 && extra.length <= 8 && extra.every((w) => /^[0-9]{1,5}(:[0-9]{1,5})?$/.test(w))) : PAIR[key] ? !(extra.length > 0 && extra.every((w) => PAIR[key].test(w))) : extra.length > 0) {
    throw refuse('AGENT_KUBECTL_ARGS_UNKNOWN', `${key.replace(':', ' ')} takes the object${key === 'port-forward' ? ' and its ports' : PAIR[key] ? ' and its pairs' : ' alone'}; "${extra.join(' ')}" is not valid`);
  }
  if (verb === 'scale' && !flags.some((f) => f.startsWith('--replicas'))) throw refuse('AGENT_KUBECTL_ARGS_UNKNOWN', 'scale needs --replicas=<0-50>');
  if (verb === 'patch' && !flags.some((f) => f === '-p' || f.startsWith('--patch'))) throw refuse('AGENT_KUBECTL_ARGS_UNKNOWN', 'patch needs -p <json>');
  const object = `${kind}/${name}`;

  // 1. a pod is reached only through a workload the service declared
  if (kind === 'pod') {
    if (['scale', 'patch', 'rollout', 'set'].includes(verb)) throw refuse('AGENT_KUBECTL_KIND_UNKNOWN', `${key.replace(':', ' ')} on a pod is refused; act on the workload that owns it`);
    if (!(await ownedPod(ctx, name))) {
      throw refuse('AGENT_POD_NOT_OWNED', `pod ${name} is not owned by a workload this machine${ctx.server.service ? ` (service ${ctx.server.service})` : ''} declares, so ${verb} on it is refused; a pod name from a caller is never taken on trust`);
    }
    return { verb: key, kind, name, argv: rebuild(verb, sub, object, flags, extra, command) };
  }
  targetAllowed(ctx.server, object);
  if (['scale'].includes(verb) && !['deployment', 'statefulset'].includes(kind)) throw refuse('AGENT_KUBECTL_KIND_UNKNOWN', `scale takes a deployment or statefulset, not ${object}`);
  if (['rollout', 'set'].includes(verb) && !WORKLOADS.includes(kind)) throw refuse('AGENT_KUBECTL_KIND_UNKNOWN', `${key.replace(':', ' ')} takes a workload, not ${object}`);
  if (POD_VERBS.includes(verb) && !WORKLOADS.includes(kind)) throw refuse('AGENT_KUBECTL_KIND_UNKNOWN', `${verb} takes a pod or a workload, not ${object}`);

  // 2. the acts only an approved command may run
  const act = verb === 'scale' ? 'scale' : verb === 'delete' ? 'delete' : ['patch', 'rollout', 'set'].includes(verb) && !['rollout:status', 'rollout:history'].includes(key) ? 'patch' : null;
  if (act) requireOwnerApproval(ctx, act, object);

  if (POD_VERBS.includes(verb)) {
    const pod = podAt(object, await podsOf(ctx, object));
    return { verb: key, kind, name, pod, argv: rebuild(verb, sub, `pod/${pod}`, flags, extra, command) };
  }
  return { verb: key, kind, name, argv: rebuild(verb, sub, object, flags, extra, command) };
}

function rebuild(verb, sub, object, flags, extra, command) {
  if (verb === 'top') return ['top', 'pod', object.slice(4), '--no-headers'];
  return [verb, ...(sub ? [sub] : []), object, ...extra, ...flags, ...(command ? ['--', ...command] : [])];
}

/** Classifies the line, runs it with the machine's own kubeconfig and namespace, and returns its output tail. */
export async function runKubectl(ctx, argv) {
  const c = await classifyKubectl(ctx, argv);
  const r = await kubectl(ctx, c.argv, { timeoutMs: 120_000 });
  const out = tailMarked(`${r.stdout}${r.stderr}`.trim() || '(no output)', 3800);
  return { ok: r.code === 0 && !r.timedOut, classified: { verb: c.verb, kind: c.kind, name: c.name, pod: c.pod ?? null }, result: r.code === 0 ? out : `kubectl ${c.verb} exited ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${out}` };
}
