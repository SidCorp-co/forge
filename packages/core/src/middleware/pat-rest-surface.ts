import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { matchedRoutes } from 'hono/route';
import { findTargetHandler, isMiddleware } from 'hono/utils/handler';
import {
  PAT_GRANT_EPOCH,
  PAT_GRANT_PREDATES_ROUTE,
  PAT_PERMISSION_ALL,
  type PatPermission,
  type PatPermissionLevel,
  patEpochRefusal,
  patGrantCovers,
  patGrantIsStatedFull,
  patPermissionPrefixes,
  patPermissionWanted,
  patPrefixForPath,
  patUngrantableFor,
} from '../credentials/pat-permissions.js';
import { askAPersonDoor } from '../credentials/pat-remedy.js';
import type { PatScope } from '../credentials/pat-scope.js';
import { isReadSentAsPost } from '../lib/reads-sent-as-post.js';
import { patEffectiveProjectIds } from '../lib/tool.js';
import { unservedRefusal } from './nearest-routes.js';
import { projectNamedBy, refuseOutsideFence } from './pat-fence.js';
import { authenticatePat, type PatPrincipal } from './require-pat.js';

export const PAT_ALLOWED_PREFIXES: readonly string[] = patPermissionPrefixes();

export const PAT_ACCEPTED_PERMISSIONS_HEADER = 'X-Accepted-Forge-Permissions';

function patSurfaceCovers(path: string): boolean {
  return PAT_ALLOWED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

const PAT_REQUEST_VAR = 'patRequestResolution';

type PatRequestResolution = {
  token: string;
  principal: PatPrincipal;
  scope: PatScope;
};

// a gate mounted at a prefix runs for every path under it, served or not, so a token's grant would otherwise answer for a route nobody serves; a `use` entry is method ALL with a (c, next) middleware, anything else is a handler that answers
export function registrationServes(r: {
  method: string;
  handler: Parameters<typeof findTargetHandler>[0];
}): boolean {
  return r.method !== 'ALL' || !isMiddleware(findTargetHandler(r.handler));
}

function routeIsServed(c: Context): boolean {
  return matchedRoutes(c).some(registrationServes);
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The PAT scope a request needs, from its method alone. */
export function scopeForMethod(method: string): 'read' | 'write' {
  return READ_METHODS.has(method.toUpperCase()) ? 'read' : 'write';
}

const VALUE_READ = /^\/api\/projects\/[^/]+\/variables\/[^/]+\/reveal$/;

/**
 * The level a token request is gated at, for the grant it wants and the scope it needs: its method's,
 * except a POST on the reads list (`lib/reads-sent-as-post.ts`), a read (ISS-1400), and a reveal, a write by any method.
 */
export function patLevelFor(method: string, path: string): PatPermissionLevel {
  if (VALUE_READ.test(path)) return 'write';
  return isReadSentAsPost(method, path) ? 'read' : scopeForMethod(method);
}

export async function beginPatRequest(
  c: Context,
  token: string,
): Promise<{ principal: PatPrincipal; scope: PatScope }> {
  const cached = c.get(PAT_REQUEST_VAR) as PatRequestResolution | undefined;
  if (cached && cached.token === token) return { principal: cached.principal, scope: cached.scope };

  const level = patLevelFor(c.req.method, c.req.path);
  const excluded = patUngrantableFor(c.req.path, c.req.method);
  const wanted = excluded ? null : patPermissionWanted(c.req.path, level);
  const tellWhatTheRouteWanted = () => {
    if (wanted !== null) c.header(PAT_ACCEPTED_PERMISSIONS_HEADER, wanted);
  };
  const principal = await authenticatePat(c, token, level, tellWhatTheRouteWanted);
  if (!principal) {
    throw new HTTPException(401, {
      message: 'invalid token',
      cause: { code: 'INVALID_TOKEN' },
    });
  }
  if (!routeIsServed(c)) {
    const { message, details } = unservedRefusal(
      c.req.method,
      c.req.path,
      `Not Found: ${c.req.method} ${c.req.path} — whatever the token holds`,
    );
    throw new HTTPException(404, { message, cause: { code: 'NOT_FOUND', details } });
  }
  if (excluded) {
    throw new HTTPException(403, {
      message:
        `${c.req.path} is kept out of what a personal or agent token can be granted ` +
        `(${excluded.pattern}): ${excluded.reason}. Use a session (browser/desktop login).`,
      cause: { code: 'PAT_NOT_PERMITTED', details: { excludedBy: excluded.pattern } },
    });
  }
  if (!patSurfaceCovers(c.req.path)) {
    throw new HTTPException(403, {
      message:
        'this route is not reachable with a personal access token — no permission on the menu ' +
        'covers it. Use a session (browser/desktop login).',
      cause: { code: 'PAT_NOT_PERMITTED' },
    });
  }
  if (!principal.scopes.includes(level)) {
    throw new HTTPException(403, {
      message: `this token lacks the '${level}' scope`,
      cause: { code: 'INSUFFICIENT_SCOPE' },
    });
  }
  const effectiveProjectIds = patEffectiveProjectIds(principal);
  assertReach(c.req.method, c.req.path, effectiveProjectIds, principal.permissions);
  await refuseOutsideFence({
    tokenId: principal.tokenId,
    fence: effectiveProjectIds,
    named: projectNamedBy(
      c.req.path,
      new URL(c.req.url).searchParams.get('projectId') ?? undefined,
      c.req.header('x-forge-project-slug'),
    ),
    method: c.req.method,
    path: c.req.path,
  });
  assertEpoch(principal, c.req.path);
  assertGranted(principal, effectiveProjectIds, c.req.path, level, wanted);
  const resolution: PatRequestResolution = {
    token,
    principal,
    scope: {
      projectIds: effectiveProjectIds,
      tokenId: principal.tokenId,
      userId: principal.userId,
      agency: principal.agency,
      onBehalfOf: principal.onBehalfOf,
      grant: principal.permissions,
      scopes: principal.scopes,
    },
  };
  c.set(PAT_REQUEST_VAR, resolution);
  return { principal: resolution.principal, scope: resolution.scope };
}

// an ecosystem's bus, read-only, is what a fenced project builds against (FB-320); the route answers
// it only to a member project of the fence, never with a steward's whole sight
// (`ecosystem/membership-service.ts:readableEcosystem`)
const ECOSYSTEM_BUS_READ = /^\/api\/ecosystems\/[0-9a-f-]{36}\/bus\/?$/i;
const readsEcosystemBus = (method: string, path: string): boolean =>
  (method === 'GET' || method === 'HEAD') && ECOSYSTEM_BUS_READ.test(path);

/**
 * An account-reach route resolves no project, so a token fenced to projects
 * cannot be fenced on it: only a token carrying its owner's whole reach may.
 * The refusal sends its caller to a person, through a door its own token opens.
 */
function assertReach(
  method: string,
  path: string,
  fence: readonly string[] | null,
  grant: readonly string[],
): void {
  const match = patPrefixForPath(path);
  if (match?.reach !== 'account' || fence === null) return;
  if (readsEcosystemBus(method, path)) return;
  throw new HTTPException(403, {
    message:
      `${path} is an account route under '${match.resource}', which resolves no project, and ` +
      'this token is fenced to projects, so no grant opens it to this token. A person signed in ' +
      `to Forge makes this change: ${askAPersonDoor(grant)}.`,
    cause: { code: 'PAT_ACCOUNT_ROUTE', details: { resource: match.resource } },
  });
}

function assertEpoch(principal: PatPrincipal, path: string): void {
  const refusal = patEpochRefusal(path, principal.grantEpoch, principal);
  if (!refusal) return;
  const { prefix, surface, routeEpoch, tokenEpoch } = refusal;
  throw new HTTPException(403, {
    message: refusal.message,
    cause: { code: PAT_GRANT_PREDATES_ROUTE, details: { prefix, surface, routeEpoch, tokenEpoch } },
  });
}

/** The PAT principal this request was admitted on, or null for any other door. */
function patRequestPrincipal(c: Context): PatPrincipal | null {
  return (c.get(PAT_REQUEST_VAR) as PatRequestResolution | undefined)?.principal ?? null;
}

/**
 * A route that mints a `*` credential for another principal is refused to a
 * token granted less than `*`, which could otherwise mint itself a wider grant.
 */
export function assertMayMintFullCredential(c: Context): void {
  const principal = patRequestPrincipal(c);
  if (!principal || patGrantIsStatedFull(principal.permissions)) return;
  throw new HTTPException(403, {
    message:
      `${c.req.path} mints a credential granted '${PAT_PERMISSION_ALL}', and this token holds ` +
      `less: ${principal.permissions.join(', ')}. Use a session, or ` +
      `a token granted '${PAT_PERMISSION_ALL}'.`,
    cause: { code: 'PAT_MINT_NEEDS_FULL_GRANT' },
  });
}

/**
 * The epoch a credential minted during this request is stamped with: the
 * admitting token's where a token admitted it, the menu's own for a session.
 */
export function mintEpochFor(c: Context): number {
  const principal = patRequestPrincipal(c);
  return principal ? Math.min(principal.grantEpoch ?? 1, PAT_GRANT_EPOCH) : PAT_GRANT_EPOCH;
}

/**
 * A token is never granted more by its own hand: a token is minted and widened from a person's
 * session, so an agent's or a fenced token is sent to a person, and a person's unfenced token to
 * minting one.
 */
function assertGranted(
  principal: PatPrincipal,
  fence: readonly string[] | null,
  path: string,
  level: PatPermissionLevel,
  wanted: PatPermission | null,
): void {
  if (patGrantCovers(principal.permissions, wanted)) return;
  const held = principal.permissions;
  const remedy =
    principal.agency === 'agent' || fence !== null
      ? `A person signed in to Forge grants it, minting a token that holds it: ${askAPersonDoor(held)}.`
      : `Mint a token that includes it, or one granted '${PAT_PERMISSION_ALL}', ` +
        'which is full access chosen on purpose.';
  throw new HTTPException(403, {
    message:
      `this token was not granted '${wanted}', which is the permission ` +
      `${path} needs for a ${level} request. It holds: ${held.join(', ')}. ${remedy}`,
    cause: { code: 'PAT_PERMISSION_REQUIRED', details: { wanted, held } },
  });
}
