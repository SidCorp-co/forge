// Pure guards of a project's server catalogue (ISS-1847, REQ-126): which machine a command may
// address. Each returns a refusal naming the rule, or null. No database, no throwing.

import {
  isServerSecretReference,
  SERVER_DEPLOY_VERSION_PATTERN,
  secretRuleOfValue,
} from '@forge/contracts/servers';
import type { Refusal } from '../lib/refusal.js';
import { credentialIn, credentialKeyIn, keyStep, screened } from './credential-rules.js';
import { isSecretParamName } from './secret-names.js';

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
    detail: `project ${projectSlug} has ${names.length} services on machine ${machine} (${names.join(', ')}); name the one the command is for`,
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

/** A decision by someone outside the machine's set: names the machine and its set, never the members. */
export function notInSetRefusal(machine: string): Refusal {
  return {
    code: 'SERVER_APPROVER_NOT_IN_SET',
    path: '/server',
    detail: `${machine} names its own approvers and you are not one; ask them via GET /api/projects/<id>/servers`,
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
  mode: 'immediate' | 'auto' | null;
};

/**
 * How an order is routed. A read, or a write on dev or stg, runs at once. A write on prod waits for
 * the approval permission holder, unless the orderer holds an active Auto grant for its cell.
 */
export function routeOf(entry: { needsApproval: boolean }, hasActiveGrant: boolean): CommandRoute {
  if (!entry.needsApproval) return { state: 'approved', mode: 'immediate' };
  if (hasActiveGrant) return { state: 'approved', mode: 'auto' };
  return { state: 'waiting_approval', mode: null };
}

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

/** The first key, at any depth, of `value` that is named like a secret; null when there is none (BC-8). */
export function secretKeyIn(raw: unknown, path = ''): string | null {
  return secretKeyWalk(screened(raw), path);
}

function secretKeyWalk(value: unknown, path: string): string | null {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const hit = secretKeyWalk(item, `${path}/${i}`);
      if (hit) return hit;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [n, [key, inner]] of Object.entries(value).entries()) {
    const step = keyStep(key, n);
    // a secret-named key holding where the secret is names no secret: `$REF`, `secret://name`, or the Docker secrets convention (`*_FILE` / `*_PATH` holding a path)
    const byReference =
      typeof inner === 'string' &&
      (isServerSecretReference(inner) || (/_(?:file|path)$/i.test(key) && /^\.?\//.test(inner)));
    if (isSecretParamName(key) && !byReference) return `${path}/${step}`;
    const hit = secretKeyWalk(inner, `${path}/${step}`);
    if (hit) return hit;
  }
  return null;
}

/** The first string value, at any depth, that is itself a credential: its path and the rule it broke (BC-8). */
export function secretValueIn(raw: unknown, path = ''): { where: string; rule: string } | null {
  const value = screened(raw);
  const own = secretValueOwnIn(value, path);
  if (own) return own;
  return credentialIn(value, path);
}

function secretValueOwnIn(value: unknown, path: string): { where: string; rule: string } | null {
  if (typeof value === 'string') {
    const rule = secretRuleOfValue(value);
    return rule ? { where: path || '/', rule } : null;
  }
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const hit = secretValueOwnIn(item, `${path}/${i}`);
      if (hit) return hit;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [n, [key, inner]] of Object.entries(value).entries()) {
    const hit = secretValueOwnIn(inner, `${path}/${keyStep(key, n)}`);
    if (hit) return hit;
  }
  return null;
}

// "a user", not "an user": a vowel letter that is sounded as a consonant takes `a`
const withArticle = (rule: string) =>
  `${/^[aeiou]/i.test(rule) && !/^(?:user|uni|use)/i.test(rule) ? 'an' : 'a'} ${rule}`;

/** The refusal for a credential in a command's `label` object, by name or by value; null when there is none (BC-8). */
export function secretFault(
  params: Record<string, unknown>,
  label: string,
  screenValues: boolean,
): Refusal | null {
  const keyText = credentialKeyIn(params, `/${label}`);
  if (keyText) return secretValueRefusal(keyText.where, keyText.rule);
  const keyed = secretKeyIn(params, `/${label}`);
  if (keyed) return secretParamRefusal(keyed);
  const valued = screenValues ? secretValueIn(params, `/${label}`) : null;
  return valued ? secretValueRefusal(valued.where, valued.rule) : null;
}

/**
 * The refusal for a credential in a free-text field a person or agent writes beside an order (the
 * note of an approve or a reject, the reason of a root session): the same function as the order's
 * own params, so a text refused in one place is refused in all of them (BC-8). Null when clean.
 */
export function textSecretFault(text: string | undefined, where: string): Refusal | null {
  if (text === undefined) return null;
  const hit = secretValueIn(text, where);
  return hit ? secretValueRefusal(hit.where, hit.rule) : null;
}

/** What the agent does after a refused report: the report is not taken, so it sends it again without the value. */
function reportAgain(where: string, what: string, ends: string): string {
  return `${where} ${what}; nothing was written and the report is still open: report again and say what happened (what changed, what failed, the variable's name) without the value, which stays on the host. ${ends}`;
}

const orderEnds = () =>
  `An order not reported within ${CLAIM_LEASE_MS / 60_000} minutes closes failed`;

/**
 * The same screen for a field the infra agent reports back (a result, a certificate's comment): the
 * refusal says what the agent then does, because the order stays claimed until it reports again.
 * `ends` names what happens if it never does (the default is an order's lease; a drop has none).
 */
export function reportTextFault(
  text: string | undefined,
  where: string,
  ends: string = orderEnds(),
): Refusal | null {
  const leak = textSecretFault(text, where);
  if (!leak) return null;
  const rule = secretValueIn(text as string, where)?.rule ?? 'credential';
  return {
    code: leak.code,
    path: where,
    detail: reportAgain(where, `holds ${withArticle(rule)}`, ends),
  };
}

/**
 * The same screen for an object the infra agent reports back (the `before` and `after` of a
 * command): keys by name and every string value by the rules an order's params get, so a Redis URL
 * or an argv with `-pX` is refused here as it is in an order. Null when clean.
 */
export function reportObjectFault(
  object: Record<string, unknown>,
  label: string,
  ends: string = orderEnds(),
): Refusal | null {
  const fault = secretFault(object, label, true);
  if (!fault) return null;
  const named = credentialKeyIn(object, `/${label}`) ? null : secretKeyIn(object, `/${label}`);
  const rule =
    credentialKeyIn(object, `/${label}`)?.rule ??
    (named ? null : secretValueIn(object, `/${label}`)?.rule);
  return {
    code: fault.code,
    path: fault.path,
    detail: reportAgain(
      fault.path,
      named ? 'is named like a secret' : `holds ${withArticle(rule ?? 'credential')}`,
      ends,
    ),
  };
}

export function secretValueRefusal(where: string, rule: string): Refusal {
  return {
    code: 'SERVER_COMMAND_PARAM_SECRET',
    path: where,
    detail: `${where} holds ${withArticle(rule)}; a command carries names and plain values to change, never a credential. Keep the secret on the machine and order the variable by its reference, such as a secret name the machine already holds`,
  };
}

export function secretParamRefusal(where: string): Refusal {
  return {
    code: 'SERVER_COMMAND_PARAM_SECRET',
    path: where,
    detail: `${where} is named like a secret; a command carries the names and values to change, never a credential, and no machine's secret is stored in Forge`,
  };
}

/** A `deploy` that names a `version` takes only the shape `v<digits>.<digits>.<digits>`; null when it names none or names a valid one. */
export function deployVersionRefusal(
  kind: string,
  action: string,
  params: Record<string, unknown>,
): Refusal | null {
  if (action !== 'deploy' || kind !== 'docker' || params.version === undefined) return null;
  const version = params.version;
  if (typeof version === 'string' && SERVER_DEPLOY_VERSION_PATTERN.test(version)) return null;
  return {
    code: 'SERVER_COMMAND_VERSION_INVALID',
    path: '/params/version',
    detail: 'version must look like v1.4.2: v, then three whole numbers joined by dots',
  };
}

export function commandUnknownRefusal(id: string): Refusal {
  return {
    code: 'SERVER_COMMAND_UNKNOWN',
    path: '/command',
    detail: `this project has no server command ${id}; GET /api/projects/<id>/servers/commands lists its history`,
  };
}

export function notWaitingRefusal(id: string, state: string): Refusal {
  return {
    code: 'SERVER_COMMAND_NOT_WAITING',
    path: '/command',
    detail: `command ${id} is ${state}, not waiting_approval, so it cannot be approved or rejected`,
  };
}

export function notReadyRefusal(id: string, state: string): Refusal {
  return {
    code: 'SERVER_COMMAND_NOT_READY',
    path: '/command',
    detail: `command ${id} is ${state}; only an approved command is claimed to run, once`,
  };
}

export function notRunningRefusal(id: string, state: string): Refusal {
  return {
    code: 'SERVER_COMMAND_NOT_RUNNING',
    path: '/command',
    detail: `command ${id} is ${state}; a result is reported once, for a command that was claimed`,
  };
}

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

export function autoNotWaitingRefusal(environment: string): Refusal {
  return {
    code: 'SERVER_AUTO_NOT_WAITING',
    path: '/environment',
    detail: `a write on ${environment} runs at once and waits for no approval, so there is nothing to switch to Auto; only a prod write waits`,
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

export const UNCLAIMED_COMMAND_RESULT = `no infra agent claimed this command within ${UNCLAIMED_MS / 60_000} minutes, so it did not run; the machine's agent may be stopped, not holding this machine or service, or its environment differs. Check the agent, then order it again`;

export const LEASE_COMMAND_RESULT = `the infra agent claimed this command and did not report within ${CLAIM_LEASE_MS / 60_000} minutes; what ran on the host is unknown, so read its state before ordering it again`;

export const LEASE_ACCESS_RESULT = `the infra agent claimed this grant and did not report within ${CLAIM_LEASE_MS / 60_000} minutes; no credential is recorded for it, so check the host before asking again`;
