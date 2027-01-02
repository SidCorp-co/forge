// Pure guards of a project's server catalogue (ISS-1847, REQ-126): which machine a command may
// address. Each returns a refusal naming the rule, or null. No database, no throwing.

import { isServerDeployTag, SERVER_COMMAND_LIMITS } from '@forge/contracts/servers';
import type { Refusal } from '../lib/refusal.js';
import { proseFault } from './order-shapes.js';

export type ServerOwner = { name: string; projectId: string; projectSlug: string };

/** A project that declared no machine takes no infrastructure command (BC-2). */
export function undeclaredRefusal(projectSlug: string, declared: number): Refusal | null {
  if (declared > 0) return null;
  return {
    code: 'SERVER_PROJECT_UNDECLARED',
    path: '/server',
    detail: `project ${projectSlug} has declared no server, so no infrastructure command runs for it; declare its machines with POST /api/projects/<id>/servers first`,
  };
}

/** A machine of another project is not this project's to command (BC-3): the refusal names both. */
export function otherProjectRefusal(
  owner: ServerOwner,
  commandProjectId: string,
  commandProjectSlug: string,
): Refusal | null {
  if (owner.projectId === commandProjectId) return null;
  return {
    code: 'SERVER_OF_OTHER_PROJECT',
    path: '/server',
    detail: `server ${owner.name} belongs to project ${owner.projectSlug}, not ${commandProjectSlug}; a command addresses only its own project's servers`,
  };
}

// ---- Services of a machine (REQ-126 BC-29) ----

export function serviceUnknownRefusal(
  service: string,
  machine: string,
  projectSlug: string,
): Refusal {
  return {
    code: 'SERVER_SERVICE_UNKNOWN',
    path: '/service',
    detail: `machine ${machine} has no service named ${service}; its services are listed by GET /api/projects/<id>/servers (project ${projectSlug} sees its own)`,
  };
}

/** A service of another project is not this project's to command: the refusal names the service, the machine and the project. */
export function serviceOtherProjectRefusal(
  service: string,
  machine: string,
  ownerSlug: string,
  commandSlug: string,
): Refusal {
  return {
    code: 'SERVER_SERVICE_OF_OTHER_PROJECT',
    path: '/service',
    detail: `service ${service} on machine ${machine} belongs to project ${ownerSlug}, not ${commandSlug}; a command runs only on its own project's services`,
  };
}

/** The machine's own responsible project has no service of its own on it: it commands nothing there until it attaches one. */
export function serviceNoneRefusal(machine: string, projectSlug: string): Refusal {
  return {
    code: 'SERVER_SERVICE_UNKNOWN',
    path: '/service',
    detail: `project ${projectSlug} is responsible for machine ${machine} but owns no service on it, so it has nothing to command there; attach one with POST /api/projects/<id>/servers/${machine}/services`,
  };
}

export function serviceRequiredRefusal(
  machine: string,
  projectSlug: string,
  names: string[],
): Refusal {
  return {
    code: 'SERVER_SERVICE_REQUIRED',
    path: '/service',
    detail: `project ${projectSlug} has ${names.length} services on machine ${machine} (${names.join(', ')}); name the one it is for in \`service\``,
  };
}

export function serviceNameTakenRefusal(
  service: string,
  machine: string,
  ownerSlug: string,
): Refusal {
  return {
    code: 'SERVER_SERVICE_NAME_TAKEN',
    path: '/name',
    detail: `machine ${machine} already has a service named ${service}, owned by project ${ownerSlug}`,
  };
}

export function serviceProjectRefusal(projectId: string): Refusal {
  return {
    code: 'SERVER_SERVICE_PROJECT_UNKNOWN',
    path: '/projectId',
    detail: `project ${projectId} does not exist, so it cannot own a service`,
  };
}

export function unknownRefusal(name: string, projectSlug: string): Refusal {
  return {
    code: 'SERVER_UNKNOWN',
    path: '/server',
    detail: `project ${projectSlug} has no server named ${name}; GET /api/projects/<id>/servers lists its machines`,
  };
}

export function nameTakenRefusal(owner: ServerOwner): Refusal {
  return {
    code: 'SERVER_NAME_TAKEN',
    path: '/name',
    detail: `a server named ${owner.name} is already declared, by project ${owner.projectSlug}; a name addresses one machine`,
  };
}

export function holderRefusal(holderId: string, projectSlug: string): Refusal {
  return {
    code: 'SERVER_HOLDER_NOT_MEMBER',
    path: '/holderId',
    detail: `user ${holderId} holds no role on project ${projectSlug}, so cannot hold one of its servers`,
  };
}

export function approverRefusal(userId: string, projectSlug: string): Refusal {
  return {
    code: 'SERVER_APPROVER_NOT_MEMBER',
    path: '/approverIds',
    detail: `user ${userId} holds no role on project ${projectSlug}, so cannot decide its machine's approvals`,
  };
}

/** A decision by someone outside the machine's set: names the machine and who may decide on it. */
export function notInSetRefusal(machine: string, approvers: string[]): Refusal {
  return {
    code: 'SERVER_APPROVER_NOT_IN_SET',
    path: '/server',
    detail: `${machine} names its own approvers and you are not one; only ${approvers.join(', ')} may decide on it`,
  };
}

/** An approval on a machine that names no approver: nobody decides there, an agent included, until the project's admin names one. */
export function noApproverRefusal(machine: string): Refusal {
  return {
    code: 'SERVER_NO_APPROVER',
    path: '/server',
    detail: `${machine} names no approver, so no one may approve on it, an agent included; a project admin names them with PATCH /api/projects/<id>/servers/${machine} { approverIds: [<member user ids>] }`,
  };
}

/** Standing full rights asked for a machine that carries services of more than one project. */
export function standingSharedRefusal(machine: string, projectSlugs: string[]): Refusal {
  return {
    code: 'SERVER_STANDING_SHARED',
    path: '/standingFullRights',
    detail: `${machine} carries projects ${projectSlugs.join(', ')}; standing full rights need one project`,
  };
}

export function k8sModeRequiredRefusal(name: string): Refusal {
  return {
    code: 'SERVER_K8S_MODE_REQUIRED',
    path: '/mode',
    detail: `server ${name} is a k8s machine, so it declares how its agent reaches the cluster: mode in_cluster (an agent with its own ServiceAccount inside it) or direct_key (an agent holding a kubeconfig outside it)`,
  };
}

export function modeNotK8sRefusal(name: string, kind: string): Refusal {
  return {
    code: 'SERVER_MODE_NOT_K8S',
    path: '/mode',
    detail: `server ${name} is a ${kind} machine; only a k8s machine declares a mode (in_cluster or direct_key)`,
  };
}

/** A machine's kind and k8s mode together: k8s names its mode, every other kind none. */
export function modeFault(name: string, kind: string, mode: string | null): Refusal | null {
  if (kind === 'k8s') return mode ? null : k8sModeRequiredRefusal(name);
  return mode ? modeNotK8sRefusal(name, kind) : null;
}

export function sameServiceEnvironmentRefusal(service: string, environment: string): Refusal {
  return {
    code: 'SERVER_UPDATE_EMPTY',
    path: '/environment',
    detail: `service ${service} already declares ${environment}; name another environment`,
  };
}

export function prodServiceHeldRefusal(services: string[]): Refusal {
  return {
    code: 'SERVER_SERVICE_PROD_HELD',
    path: '/service',
    detail: `the project's tier policy holds lowering a service declared prod (${services.join(', ')}) for a person, and removing it would let it be added again lower, so an agent's credential does not remove it; lower it first with PATCH /api/projects/<id>/servers/<server>/services/<service>, which waits for an approver of the machine, or a person signed in to Forge removes it`,
  };
}

export function liftRefusal(
  service: string,
  machine: string,
  environment: string,
  wordFor: string | null,
): Refusal {
  const word = wordFor
    ? `, or their word in the room naming it, recorded at POST /api/projects/<id>/support/tier-approvals { rid, thread, message, act: "${wordFor}", resource: { kind: "server", name: "${machine}" } }, lets you ask again; never send them to a page`
    : '';
  return {
    code: 'SERVER_SERVICE_LIFT_REFUSED',
    path: '/environment',
    detail: `the project's tier policy holds declaring service ${service} ${environment} on production machine ${machine}, which lets its deploys and restarts run with no approval: a holder of servers.approve named in its approver set makes it${word}`,
  };
}

export function stdoutSecretRefusal(why: string): Refusal {
  return {
    code: 'SERVER_STDOUT_SECRET_REFUSED',
    path: '/stdoutSecret',
    detail: `${why}. Nothing was ordered.`,
  };
}

export function emptyUpdateRefusal(): Refusal {
  return {
    code: 'SERVER_UPDATE_EMPTY',
    path: '',
    detail: 'a server update changes at least one of role, kind, environment, holderId',
  };
}

// ---- Commands and Auto grants (ISS-1847, REQ-126 BC-4..7, BC-23..26) ----

export type CommandRoute = {
  state: 'approved' | 'waiting_approval';
  mode: 'immediate' | 'auto' | 'approved' | null;
};

/**
 * How an order is routed: at once, unless the project's tier policy holds the act, where it waits for
 * a person's decision or word (ISS-2418), or runs under the orderer's active Auto grant for its cell.
 */
export function routeOf(
  entry: { needsApproval: boolean },
  hasActiveGrant: boolean,
  declarationApproved = false,
): CommandRoute {
  if (declarationApproved) return { state: 'approved', mode: 'approved' };
  if (!entry.needsApproval) return { state: 'approved', mode: 'immediate' };
  if (hasActiveGrant) return { state: 'approved', mode: 'auto' };
  return { state: 'waiting_approval', mode: null };
}

export const approvedThrough = (by?: { id: string; approverId: string | null }) =>
  by
    ? {
        approverId: by.approverId,
        decisionNote: `its declared read was approved in command ${by.id}`,
      }
    : {};

export function unsupportedActionRefusal(
  serverName: string,
  kind: string,
  action: string,
  offered: readonly string[],
): Refusal {
  return {
    code: 'SERVER_ACTION_UNSUPPORTED',
    path: '/action',
    detail: `server ${serverName} is a ${kind} machine and takes no ${action}; it takes ${offered.join(', ')}`,
  };
}

/**
 * The refusal for a note, a role or a reason written beside an order (the note of an approve or a
 * reject, the reason of a root session, a machine's role): prose up to 200 characters, never a value
 * (ISS-1889). Null when clean or absent.
 */
export function textSecretFault(
  text: string | undefined,
  where: string,
  minWords = 2,
): Refusal | null {
  return proseFault(text, where, minWords);
}

/** A `deploy` that names a `version` takes a docker image tag (registry grammar, never `latest`); null when it names none or a valid one. */
export function deployVersionRefusal(
  kind: string,
  action: string,
  params: Record<string, unknown>,
): Refusal | null {
  if (action !== 'deploy' || kind !== 'docker' || params.version === undefined) return null;
  const version = params.version;
  if (isServerDeployTag(version)) return null;
  return {
    code: 'SERVER_COMMAND_VERSION_INVALID',
    path: '/params/version',
    detail:
      'version is an image tag: 1-128 letters, digits, _ . - (not first . or -), never latest',
  };
}

export function commandUnknownRefusal(id: string): Refusal {
  return {
    code: 'SERVER_COMMAND_UNKNOWN',
    path: '/command',
    detail: `this project has no server command ${id}; GET /api/projects/<id>/servers/commands lists its history`,
  };
}

export { notReadyRefusal, notRunningRefusal, notWaitingRefusal } from './command-refusals.js';

export function signatureMismatchRefusal(id: string): Refusal {
  return {
    code: 'SERVER_COMMAND_SIGNATURE_MISMATCH',
    path: '/signature',
    detail: `the signature does not match command ${id} as core signed it; report with the signature its claim returned`,
  };
}

export function grantEndedRefusal(id: string): Refusal {
  return {
    code: 'SERVER_COMMAND_GRANT_ENDED',
    path: '/command',
    detail: `command ${id} was ordered under an Auto grant that has since expired or been revoked, so it did not run; order it again to wait for approval`,
  };
}

/** An orderer that is an agent never decides its own order (the approval is a person's, or another holder's). */
export function selfApprovalRefusal(id: string): Refusal {
  return {
    code: 'SERVER_COMMAND_SELF_APPROVAL',
    path: '/command',
    detail: `command ${id} was ordered by this same agent account; an agent does not approve its own order, so a holder of servers.approve who did not order it decides`,
  };
}

export function autoNotWaitingRefusal(environment: string, tier: string): Refusal {
  return {
    code: 'SERVER_AUTO_NOT_WAITING',
    path: '/environment',
    detail: `a write on ${environment} (${tier} tier) does not wait for an approval under this project's policy, so there is nothing to switch to Auto; only a write on a tier whose policy says approval waits`,
  };
}

/** A cell that is a Deny cell (another project's machine, an undeclared one) never becomes Auto (BC-26). */
export function autoDeniedRefusal(why: string): Refusal {
  return {
    code: 'SERVER_AUTO_CELL_DENIED',
    path: '/server',
    detail: `a Deny cell never becomes Auto: ${why}`,
  };
}

export function autoServiceAloneRefusal(service: string): Refusal {
  return {
    code: 'SERVER_AUTO_CELL_DENIED',
    path: '/server',
    detail: `service ${service} is named without its machine; send \`server\` with it, or leave both out for every machine of the cell`,
  };
}

export function grantCovers(
  grant: { serverName: string | null; serviceName: string | null },
  order: { server: string; service: string },
): boolean {
  if (grant.serverName === null) return true;
  return grant.serverName === order.server && grant.serviceName === order.service;
}

export function granteeRefusal(granteeId: string, projectSlug: string): Refusal {
  return {
    code: 'SERVER_AUTO_GRANTEE_NOT_MEMBER',
    path: '/granteeId',
    detail: `user ${granteeId} holds no role on project ${projectSlug}, so cannot hold an Auto grant on its servers`,
  };
}

export function expiryRefusal(maxDays: number, why: string): Refusal {
  return {
    code: 'SERVER_AUTO_EXPIRY_INVALID',
    path: '/expiresAt',
    detail: `${why}; an Auto grant ends in the future and within ${maxDays} days`,
  };
}

export function grantUnknownRefusal(id: string): Refusal {
  return {
    code: 'SERVER_AUTO_GRANT_UNKNOWN',
    path: '/grant',
    detail: `this project has no Auto grant ${id}; GET /api/projects/<id>/servers/auto-grants lists them`,
  };
}

/** The expiry an Auto grant asked for, as a refusal when it is not a future time within the cap. */
export function expiryFault(expiresAt: Date, now: Date, maxDays: number): Refusal | null {
  if (Number.isNaN(expiresAt.getTime())) return expiryRefusal(maxDays, 'expiresAt is not a time');
  if (expiresAt.getTime() <= now.getTime()) return expiryRefusal(maxDays, 'expiresAt has passed');
  if (expiresAt.getTime() > now.getTime() + maxDays * 86_400_000) {
    return expiryRefusal(maxDays, `expiresAt is more than ${maxDays} days away`);
  }
  return null;
}

/** Whether a grant row lets a command run now: not revoked, not past its end. */
export function grantStateOf(
  grant: { expiresAt: Date; revokedAt: Date | null },
  now: Date,
): 'active' | 'expired' | 'revoked' {
  if (grant.revokedAt) return 'revoked';
  return grant.expiresAt.getTime() > now.getTime() ? 'active' : 'expired';
}

/**
 * How long a claimed command or grant waits for the infra agent's report before core closes it
 * failed. The agent's longest single step is a database backup, capped at ten minutes, so a claim
 * older than this is one whose agent died, was restarted or lost its way to core.
 */
export const CLAIM_LEASE_MS = 30 * 60 * 1000;

export const claimCutoff = (now: Date): Date => new Date(now.getTime() - CLAIM_LEASE_MS);

/** An approved command no agent claimed within this long is closed failed, never left `approved` for ever. */
export const UNCLAIMED_MS = 10 * 60 * 1000;

export const unclaimedCutoff = (now: Date): Date => new Date(now.getTime() - UNCLAIMED_MS);

export const AGENT_HELD_MS = CLAIM_LEASE_MS;

export const agentHeld = (seenAt: string | null, since: string, now: Date): boolean =>
  new Date(seenAt ?? since).getTime() > now.getTime() - AGENT_HELD_MS;

function agentRecordOf(
  seenAt: string | null,
  lastClaim: { action: string; state: string; claimedAt: string } | null,
): string {
  const claim = lastClaim
    ? `the last command an agent claimed on it was a ${lastClaim.action} at ${lastClaim.claimedAt}, now ${lastClaim.state}`
    : null;
  if (seenAt)
    return claim
      ? `its agent was last seen at ${seenAt}; ${claim}`
      : `its agent was last seen at ${seenAt}`;
  return claim
    ? `no agent pass is recorded on it; ${claim}`
    : 'no agent pass and no claimed command are recorded on it';
}

export const INSTALL_AGENT = (machine: string) =>
  `an infra agent is installed on its host as packages/infra-agent/README.md (Install) says: a forge-infra-agent@<project slug> unit whose config lists ${machine}, under a token holding servers.command on that project`;

export type OrderFor = { service: string; projectSlug: string; holderRuns: boolean };

function runnersOf(machine: string, responsible: string, order: OrderFor | undefined): string {
  if (!order || order.projectSlug === responsible) return '';
  return order.holderRuns
    ? ` An agent of ${responsible} runs the orders of every service on ${machine}, ${order.service} of ${order.projectSlug} included; an agent of ${order.projectSlug} runs only its own.`
    : ` This order hands ${order.projectSlug}'s secrets or relays its access grant, so only an agent of ${order.projectSlug} runs it.`;
}

export function noAgentDetail(
  server: {
    name: string;
    projectSlug: string;
    holder: { name: string } | null;
    agentSeenAt: string | null;
  },
  lastClaim: { action: string; state: string; claimedAt: string } | null,
  order?: OrderFor,
  outcome = 'this order would wait unclaimed and run nothing',
): string {
  const last = agentRecordOf(server.agentSeenAt, lastClaim);
  const who = server.holder ? `, held by ${server.holder.name}` : '';
  return `no infra agent holds ${server.name} (${last}), so ${outcome}.${runnersOf(server.name, server.projectSlug, order)} Placing one is an operations act of its responsible project ${server.projectSlug}${who}: ${INSTALL_AGENT(server.name)}. Ask there, then try again`;
}

export const UNCLAIMED_COMMAND_RESULT = `no infra agent claimed this command within ${UNCLAIMED_MS / 60_000} minutes, so it did not run; the machine's agent may be stopped, not holding this machine or service, or its environment differs. Check the agent, then order it again`;

export const LEASE_COMMAND_RESULT = `the infra agent claimed this command and did not report within ${CLAIM_LEASE_MS / 60_000} minutes; what ran on the host is unknown, so read its state before ordering it again`;

export const LEASE_ACCESS_RESULT = `the infra agent claimed this grant and did not report within ${CLAIM_LEASE_MS / 60_000} minutes; no credential is recorded for it, so check the host before asking again`;

export function paramsSizeFault(params: Record<string, unknown>, label: string): Refusal | null {
  if (JSON.stringify(params).length > SERVER_COMMAND_LIMITS.paramsBytes) {
    return {
      code: 'SERVER_COMMAND_PARAM_SHAPE',
      path: `/${label}`,
      detail: `${label} is over ${SERVER_COMMAND_LIMITS.paramsBytes} characters; a command carries the names and values to change, not a payload`,
    };
  }
  return null;
}
