// Pure guards of a scoped access grant (ISS-1847, REQ-126 BC-27, BC-28): which kind a machine takes,
// what a scope may name, and what a report may carry. Each returns a refusal naming the rule, or
// null. No database, no throwing.

import {
  SERVER_ACCESS_KIND_SERVERS,
  SERVER_ACCESS_LIMITS,
  SERVER_APP_OPERATIONS,
  SERVER_SESSION_LINE_KIND_OF,
  type ServerAccessKind,
  type ServerEnvironment,
  type ServerKind,
  serverActionsOf,
} from '@forge/contracts/servers';
import type { Refusal } from '../lib/refusal.js';
import { keyShown as keyStep } from './order-shapes.js';
import { textSecretFault } from './rules.js';

const SESSIONS_DOOR = 'POST /api/projects/<id>/servers/sessions { grantId }';
const LINES_DOOR = 'POST /api/projects/<id>/servers/session-lines { sessionId, line }';
const COMMANDS_DOOR = 'POST /api/projects/<id>/servers/commands';

/** What a root_session's reason is, stated once for the request's shape, its refusal and its card. */
export const ROOT_REASON_RULE = `a root_session names why host root is needed in prose, two words at least and up to ${SERVER_ACCESS_LIMITS.reason} characters, so the approver decides on it and the history keeps it`;

/**
 * How a root_session is used, by the kind of machine it is on (ISS-2377): it mints no credential, so
 * its handle, handoffPath and certificate stay null and it is never claimed; its grantee opens the
 * recorded session and orders lines in it, and the machine's kind says what a line may do there.
 */
export function rootSessionUse(serverKind: ServerKind | null): string {
  const none =
    'A root session mints no credential (handle, handoffPath and certificate stay null) and is never claimed.';
  const line = serverKind ? SERVER_SESSION_LINE_KIND_OF[serverKind] : null;
  if (!line) {
    return `${none} Once approved it is active: ${SESSIONS_DOOR} opens the recorded session, and on a ${serverKind ?? 'no longer declared'} machine core runs no session line, so the session records what a person types over their own ssh certificate; an agent orders its work with ${COMMANDS_DOOR}.`;
  }
  const writes =
    line === 'kubectl'
      ? `a kubectl line that writes is refused (order the write with ${COMMANDS_DOOR})`
      : 'an exec line that writes becomes an exec command waiting for its own approval';
  return `${none} Once approved it is active: ${SESSIONS_DOOR} opens the recorded session, then ${LINES_DOOR} orders each ${line} line in it; on this ${serverKind} machine a read-only line runs at once and ${writes}.`;
}

/**
 * An agent's root_session on a machine whose session runs no line would be approved and opened and then
 * run nothing (ISS-2377), so it is refused before anyone approves it, naming the door that does the job.
 */
export function agentRootRefusal(
  serverName: string,
  serverKind: ServerKind,
  environment: ServerEnvironment,
): Refusal | null {
  if (SERVER_SESSION_LINE_KIND_OF[serverKind]) return null;
  const acts = serverActionsOf(serverKind, environment).map((a) => a.action);
  return {
    code: 'SERVER_ACCESS_KIND_UNSUPPORTED',
    path: '/kind',
    detail: `server ${serverName} is a ${serverKind} machine, where core runs no session line: an agent's root_session there would be approved and opened and then run nothing, so it is refused before anyone approves it. Order the work with ${COMMANDS_DOOR} (${acts.join(', ')} on this machine), naming any secret as secret://<name>`,
  };
}

const DATABASE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
/** One OpenSSH public key line: its type, the base64 key, and an optional comment (dropped). */
const SSH_PUBLIC_KEY =
  /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) ([A-Za-z0-9+/]+={0,3})(?: .*)?$/;
const SSH_PRINCIPAL = /^[a-z_][a-z0-9_-]*$/;
const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const denied = (path: string, detail: string): Refusal => ({
  code: 'SERVER_ACCESS_SCOPE_DENIED',
  path,
  detail,
});

export function accessKindRefusal(
  serverName: string,
  serverKind: ServerKind,
  kind: ServerAccessKind,
): Refusal | null {
  const takes = SERVER_ACCESS_KIND_SERVERS[kind];
  if (takes.includes(serverKind)) return null;
  const kinds = Object.entries(SERVER_ACCESS_KIND_SERVERS)
    .filter(([, on]) => on.includes(serverKind))
    .map(([k]) => k);
  const alt = kinds.length
    ? `, and ${serverKind} takes ${kinds.join(', ')}`
    : `, and a ${serverKind} machine takes no scoped access`;
  return {
    code: 'SERVER_ACCESS_KIND_UNSUPPORTED',
    path: '/kind',
    detail: `server ${serverName} is a ${serverKind} machine; ${kind} is minted on ${takes.join(' or ')} machines${alt}`,
  };
}

function sshScope(
  scope: Record<string, unknown>,
  keys: string[],
): { refusal: Refusal } | { scope: Record<string, unknown> } {
  const extra = keys.find((k) => k !== 'publicKey' && k !== 'principal');
  const shown = extra === undefined ? '' : keyStep(extra, keys.indexOf(extra));
  if (extra) {
    return {
      refusal: denied(
        `/scope/${shown}`,
        `an ssh_cert is for one public key and one login, scope { publicKey, principal }; ${shown} is outside it`,
      ),
    };
  }
  const key = scope.publicKey;
  if (typeof key === 'string' && /PRIVATE KEY/.test(key)) {
    return {
      refusal: denied(
        '/scope/publicKey',
        'publicKey carries a private key; send only the one-line public key (the .pub file), and treat the private key you pasted as exposed',
      ),
    };
  }
  const line = typeof key === 'string' ? key.trim() : '';
  const parts = SSH_PUBLIC_KEY.exec(line);
  if (!parts || line.length > SERVER_ACCESS_LIMITS.sshPublicKey || /[\r\n]/.test(line)) {
    return {
      refusal: denied(
        '/scope/publicKey',
        `publicKey is one OpenSSH public key line ("ssh-ed25519 AAAA… comment", up to ${SERVER_ACCESS_LIMITS.sshPublicKey} characters), the content of a .pub file`,
      ),
    };
  }
  const principal = scope.principal;
  if (principal === 'root') {
    return {
      refusal: denied(
        '/scope/principal',
        'an ssh_cert never admits root; host root is a root_session, one approved session of at most an hour',
      ),
    };
  }
  if (
    typeof principal !== 'string' ||
    principal.length > SERVER_ACCESS_LIMITS.sshPrincipal ||
    !SSH_PRINCIPAL.test(principal)
  ) {
    return {
      refusal: denied(
        '/scope/principal',
        `principal is the one login the certificate admits on the machine (lower-case letters, digits, _ and -, up to ${SERVER_ACCESS_LIMITS.sshPrincipal}); never a list or a pattern`,
      ),
    };
  }
  return { scope: { publicKey: `${parts[1]} ${parts[2]}`, principal } };
}

function rootScope(
  scope: Record<string, unknown>,
  keys: string[],
): { refusal: Refusal } | { scope: Record<string, unknown> } {
  const extra = keys.find((k) => k !== 'reason');
  const shown = extra === undefined ? '' : keyStep(extra, keys.indexOf(extra));
  if (extra) {
    return {
      refusal: denied(
        `/scope/${shown}`,
        `a root_session is for one recorded session as root, scope { reason }; ${shown} is outside it`,
      ),
    };
  }
  const reason = typeof scope.reason === 'string' ? scope.reason.trim() : '';
  if (reason === '') return { refusal: denied('/scope/reason', ROOT_REASON_RULE) };
  // one rule for the reason: the prose check holds the length and the words, under this door's code
  const leak = textSecretFault(reason, '/scope/reason');
  if (leak) return { refusal: denied('/scope/reason', `${ROOT_REASON_RULE}; ${leak.detail}`) };
  return { scope: { reason } };
}

/**
 * An app_token names apps of the requesting project on that machine (BC-28). The catalogue maps an
 * app to a service by NAME only (a `server_services` row holds no Coolify uuid), so an app name is
 * read as the service name. An app that is another project's service, or no service of the machine,
 * is refused naming the app, the machine and the owning project.
 */
export function appsOwnershipRefusal(
  scope: Record<string, unknown>,
  machine: string,
  services: { name: string; projectId: string; projectSlug: string }[],
  projectId: string,
  projectSlug: string,
): Refusal | null {
  for (const app of scope.apps as string[]) {
    const service = services.find((v) => v.name === app);
    if (!service) {
      return {
        code: 'SERVER_ACCESS_APP_UNKNOWN',
        path: '/scope/apps',
        detail: `app ${app} is no service of machine ${machine}, so project ${projectSlug} cannot hold a token for it; an app_token names services of its own project on the machine (listed by GET /api/projects/<id>/servers)`,
      };
    }
    if (service.projectId !== projectId) {
      return {
        code: 'SERVER_ACCESS_APP_OF_OTHER_PROJECT',
        path: '/scope/apps',
        detail: `app ${app} on machine ${machine} belongs to project ${service.projectSlug}, not ${projectSlug}; an app_token is for its own project's services only`,
      };
    }
  }
  return null;
}

/** The scope as the kind allows it: one database, or named apps with deploy and logs only. */
export function scopeFault(
  kind: ServerAccessKind,
  scope: Record<string, unknown>,
): { refusal: Refusal } | { scope: Record<string, unknown> } {
  const keys = Object.keys(scope);
  if (kind === 'db_readonly') {
    const extra = keys.find((k) => k !== 'database');
    const shown = extra === undefined ? '' : keyStep(extra, keys.indexOf(extra));
    if (extra) {
      return {
        refusal: denied(
          `/scope/${shown}`,
          `a db_readonly grant is for one database, scope { database }; ${shown} is outside it`,
        ),
      };
    }
    const database = scope.database;
    if (
      typeof database !== 'string' ||
      database.length > SERVER_ACCESS_LIMITS.database ||
      !DATABASE_NAME.test(database)
    ) {
      return {
        refusal: denied(
          '/scope/database',
          `a db_readonly grant names exactly one database (letters, digits, _ and -, up to ${SERVER_ACCESS_LIMITS.database}); never a list, a pattern or all of them`,
        ),
      };
    }
    return { scope: { database } };
  }
  if (kind === 'ssh_cert') return sshScope(scope, keys);
  if (kind === 'root_session') return rootScope(scope, keys);
  const extra = keys.find((k) => k !== 'apps' && k !== 'operations');
  const shown = extra === undefined ? '' : keyStep(extra, keys.indexOf(extra));
  if (extra) {
    return {
      refusal: denied(
        `/scope/${shown}`,
        `an app_token is for named apps and the operations ${SERVER_APP_OPERATIONS.join(' and ')}, scope { apps, operations? }; ${shown} is outside it`,
      ),
    };
  }
  const apps = scope.apps;
  if (
    !Array.isArray(apps) ||
    apps.length === 0 ||
    apps.length > SERVER_ACCESS_LIMITS.apps ||
    !apps.every((a) => typeof a === 'string' && APP_NAME.test(a))
  ) {
    return {
      refusal: denied(
        '/scope/apps',
        `an app_token names its apps, one to ${SERVER_ACCESS_LIMITS.apps} application names of this project's machine; never all apps or a pattern`,
      ),
    };
  }
  const operations = scope.operations ?? [...SERVER_APP_OPERATIONS];
  if (!Array.isArray(operations) || operations.length === 0) {
    return {
      refusal: denied(
        '/scope/operations',
        `operations is a non-empty list of ${SERVER_APP_OPERATIONS.join(' and ')}`,
      ),
    };
  }
  const beyond = operations.find((o) => !(SERVER_APP_OPERATIONS as readonly unknown[]).includes(o));
  if (beyond !== undefined) {
    return {
      refusal: denied(
        '/scope/operations',
        `operation ${String(beyond)} is out of scope; an app_token deploys and reads logs, nothing else`,
      ),
    };
  }
  return {
    scope: {
      apps: [...new Set(apps as string[])].sort(),
      operations: [...new Set(operations as string[])].sort(),
    },
  };
}

export function accessExpiryRefusal(expiresAt: Date, now: Date): Refusal | null {
  const max = SERVER_ACCESS_LIMITS.maxDays;
  const why = Number.isNaN(expiresAt.getTime())
    ? 'expiresAt is not a time'
    : expiresAt.getTime() <= now.getTime()
      ? 'expiresAt has passed'
      : expiresAt.getTime() > now.getTime() + max * 86_400_000
        ? `expiresAt is more than ${max} days away`
        : null;
  return why
    ? {
        code: 'SERVER_ACCESS_EXPIRY_INVALID',
        path: '/expiresAt',
        detail: `${why}; a scoped credential ends in the future and within ${max} days`,
      }
    : null;
}

/** An ssh_cert asked by someone without the shell permission: no approval stands in for it. */
export function shellNotHeldRefusal(projectSlug: string): Refusal {
  return {
    code: 'SERVER_SHELL_NOT_HELD',
    path: '/kind',
    detail: `an ssh_cert needs the servers.shell permission on project ${projectSlug}, which its admins hold and a member holds only where the project's grant names it; ask an admin of ${projectSlug} for it, or to ask for the certificate`,
  };
}

export function certExpiryRefusal(maxMinutes: number): Refusal {
  return {
    code: 'SERVER_ACCESS_EXPIRY_INVALID',
    path: '/expiresAt',
    detail: `an ssh_cert lasts at most ${maxMinutes} minutes from the request; leave expiresAt out for the full ${maxMinutes}, or send a nearer one`,
  };
}

/** `standingDays` renews an ssh_cert; on any other kind it has nothing to renew. */
export function standingKindRefusal(kind: string): Refusal {
  if (kind === 'root_session') {
    return {
      code: 'SERVER_ACCESS_STANDING_INVALID',
      path: '/standingDays',
      detail:
        'host root is never standing or renewed; a root_session is one approved session of at most an hour, asked again each time',
    };
  }
  return {
    code: 'SERVER_ACCESS_STANDING_INVALID',
    path: '/standingDays',
    detail: `standingDays renews an ssh_cert's hour certificate while the grant stands; a ${kind} grant names its end with expiresAt instead`,
  };
}

export function rootExpiryRefusal(maxMinutes: number): Refusal {
  return {
    code: 'SERVER_ACCESS_EXPIRY_INVALID',
    path: '/expiresAt',
    detail: `a root_session lasts at most ${maxMinutes} minutes from the request; leave expiresAt out for the full ${maxMinutes}, or send a nearer one`,
  };
}

export function expiryRequiredRefusal(kind: string): Refusal {
  return {
    code: 'SERVER_ACCESS_EXPIRY_INVALID',
    path: '/expiresAt',
    detail: `a ${kind} grant names when it ends: expiresAt is required (only an ssh_cert takes none, its certificate lasting one hour)`,
  };
}

const at = (code: Refusal['code'], path: string, detail: string): Refusal => ({
  code,
  path,
  detail,
});

export const accessUnknownRefusal = (id: string) =>
  at(
    'SERVER_ACCESS_UNKNOWN',
    '/grant',
    `this project has no access grant ${id}; GET /api/projects/<id>/servers/access-grants lists them`,
  );

export const accessNotWaitingRefusal = (id: string, state: string) =>
  at(
    'SERVER_ACCESS_NOT_WAITING',
    '/grant',
    `access grant ${id} is ${state}, not waiting_approval, so it cannot be approved or rejected`,
  );

export const accessNotReadyRefusal = (id: string, state: string) =>
  at(
    'SERVER_ACCESS_NOT_READY',
    '/grant',
    `access grant ${id} is ${state}; only an approved, unrevoked, unexpired grant is claimed to mint its credential, once`,
  );

/** A claim of a root_session: there is nothing to mint, so the refusal says how the grant is used instead. */
export const rootNotClaimedRefusal = (id: string, state: string, serverKind: ServerKind | null) =>
  at(
    'SERVER_ACCESS_NOT_READY',
    '/grant',
    `access grant ${id} is a root_session (${state}); a claim mints a credential and a root session has none to mint. ${rootSessionUse(serverKind)}`,
  );

export const accessNotIssuingRefusal = (id: string, state: string) =>
  at(
    'SERVER_ACCESS_NOT_ISSUING',
    '/grant',
    `access grant ${id} is ${state}; a result is reported once, for a grant that was claimed`,
  );

export const accessSelfApprovalRefusal = (id: string) =>
  at(
    'SERVER_ACCESS_SELF_APPROVAL',
    '/grant',
    `access grant ${id} was asked by this same agent account; an agent does not approve its own credential, so a holder of servers.approve who did not ask decides`,
  );

export const accessSignatureRefusal = (id: string) =>
  at(
    'SERVER_ACCESS_SIGNATURE_MISMATCH',
    '/signature',
    `the signature does not match access grant ${id} as core signed it; report with the signature its claim returned`,
  );

export const accessNotDroppableRefusal = (id: string, why: string) =>
  at('SERVER_ACCESS_NOT_DROPPABLE', '/grant', `access grant ${id} ${why}`);

const CERTIFICATE_LINE =
  /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))-cert-v01@openssh\.com [A-Za-z0-9+/]+={0,3}(?: [^\r\n]*)?$/;

/** A reported certificate is one OpenSSH certificate line; anything else, a private key above all, is refused. */
export function reportCertificateRefusal(certificate: string): Refusal | null {
  if (CERTIFICATE_LINE.test(certificate.trim())) return null;
  return at(
    'SERVER_ACCESS_REPORT_INVALID',
    '/certificate',
    'certificate is one OpenSSH certificate line ("ssh-ed25519-cert-v01@openssh.com AAAA…"), the content of the -cert.pub file ssh-keygen -s writes; nothing else is stored',
  );
}
