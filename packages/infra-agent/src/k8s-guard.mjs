// The two guards a Kubernetes key does not hold itself (ISS-1847, REQ-126), as the agent's own
// refusals by name. The machine's kubeconfig reaches the whole namespace; these keep one project's
// command inside its own services and keep the destructive acts behind a person's approval.
//
//  1. A pod is never reached by a name the caller gives. exec, attach, port-forward and pod delete
//     resolve their pods from the selector of a workload the service declared, and keep only the pods
//     that workload owns (owner reference), so a label two workloads share cannot widen the reach.
//  2. patch, scale or delete of a statefulset, and delete of a deployment, service or configmap, run
//     only on a command core marked `approved`: an `immediate` or `auto` command is refused here even
//     on a dev or stg name. Who may approve is core's (`servers.approve`); the agent holds that these
//     acts are never run unattended.

import { AgentRefusal } from './params.mjs';

const POD_NAME = /^[a-z0-9][a-z0-9.-]{0,252}$/;
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether this verb on this kind of object is an act only an approved command may run. */
export function isOwnerApprovalAct(verb, kind) {
  if (kind === 'statefulset') return verb === 'patch' || verb === 'scale' || verb === 'delete';
  if (verb === 'delete') return kind === 'deployment' || kind === 'service' || kind === 'configmap';
  return false;
}

/** Refuses an owner-approval act whose command was not approved; the ctx carries core's `mode`. */
export function requireOwnerApproval(ctx, verb, target) {
  const [kind, name] = target.split('/');
  if (!isOwnerApprovalAct(verb, kind)) return;
  if (ctx.mode !== 'approved') {
    throw new AgentRefusal(
      'AGENT_OWNER_APPROVAL_REQUIRED',
      `${verb} of ${target} on ${ctx.server.name} runs only after an approval (servers.approve), never at once and never under an Auto grant; this command came as "${ctx.mode ?? 'unmarked'}"`,
    );
  }
  return name;
}

function ownedBy(kind, name, ref) {
  if (kind === 'deployment') return ref.kind === 'ReplicaSet' && new RegExp(`^${escaped(name)}-[a-z0-9]+$`).test(ref.name ?? '');
  if (kind === 'statefulset') return ref.kind === 'StatefulSet' && ref.name === name;
  if (kind === 'daemonset') return ref.kind === 'DaemonSet' && ref.name === name;
  return false;
}

/**
 * The names of the pods a workload owns, from a pod list the workload's own selector produced and
 * sorted by name, so an index means the same pod twice. A pod another workload owns, or no owner
 * lists, is not the workload's even when it carries its labels.
 */
export function ownedPodNames(target, podList) {
  const [kind, name] = target.split('/');
  return (podList.items ?? [])
    .filter((p) => (p.metadata?.ownerReferences ?? []).some((ref) => ownedBy(kind, name, ref)))
    .map((p) => p.metadata?.name)
    .filter((n) => typeof n === 'string' && POD_NAME.test(n))
    .sort();
}

/** The pod at `index` of the owned list, or a refusal naming how many the workload has. */
export function podAt(target, names, index = 0) {
  if (names.length === 0) {
    throw new AgentRefusal('AGENT_NO_OWNED_POD', `${target} owns no pod to act on`);
  }
  if (index >= names.length) {
    throw new AgentRefusal('AGENT_NO_OWNED_POD', `${target} owns ${names.length} pod(s); index ${index} is past them`);
  }
  return names[index];
}
