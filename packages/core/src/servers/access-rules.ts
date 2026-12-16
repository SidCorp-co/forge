// Pure guards of a scoped access grant (ISS-1847, REQ-126 BC-27, BC-28): which kind a machine takes,
// what a scope may name, and what a report may carry. Each returns a refusal naming the rule, or
// null. No database, no throwing.

import {
  SERVER_ACCESS_KIND_SERVERS,
  SERVER_ACCESS_LIMITS,
  SERVER_APP_OPERATIONS,
  type ServerAccessKind,
  type ServerKind,
} from '@forge/contracts/servers';
import type { Refusal } from '../lib/refusal.js';

const DATABASE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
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

/** The scope as the kind allows it: one database, or named apps with deploy and logs only. */
export function scopeFault(
  kind: ServerAccessKind,
  scope: Record<string, unknown>,
): { refusal: Refusal } | { scope: Record<string, unknown> } {
  const keys = Object.keys(scope);
  if (kind === 'db_readonly') {
    const extra = keys.find((k) => k !== 'database');
    if (extra) {
      return {
        refusal: denied(
          `/scope/${extra}`,
          `a db_readonly grant is for one database, scope { database }; ${extra} is outside it`,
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
  const extra = keys.find((k) => k !== 'apps' && k !== 'operations');
  if (extra) {
    return {
      refusal: denied(
        `/scope/${extra}`,
        `an app_token is for named apps and the operations ${SERVER_APP_OPERATIONS.join(' and ')}, scope { apps, operations? }; ${extra} is outside it`,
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

/** A report that carries a connection string or a password or token pair is refused: core never holds the value. */
const CREDENTIAL_SHAPES: readonly RegExp[] = [
  /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]+@/i,
  /(?:password|passwd|pwd|secret|token)\s*[=:]\s*\S{6,}/i,
];

export function reportSecretRefusal(where: string, text: string): Refusal | null {
  if (!CREDENTIAL_SHAPES.some((p) => p.test(text))) return null;
  return at(
    'SERVER_ACCESS_REPORT_SECRET',
    where,
    `${where} looks like it carries a credential (a connection string or a password or token pair); a grant reports its handle and the host path only, and the value stays on the host`,
  );
}
