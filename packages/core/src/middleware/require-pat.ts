import type { ActorAgency } from '@forge/contracts/permissions';
import type { Context, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { writeMcpAudit } from '../credentials/mcp-audit.js';
import { resourceMetadataUrl } from '../credentials/mcp-oauth-metadata.js';
import { touchPatUsage, verifyPat } from '../credentials/pat.js';
import { isPatLike, isPatValid } from '../credentials/pat-format.js';
import type { StatedPatGrant } from '../credentials/pat-permissions.js';
import { patPrincipalOf } from '../credentials/pat-principal.js';
import { tokenChanged } from '../credentials/ports.js';
import { background } from '../lib/background.js';
import { logger } from '../lib/logger.js';
import { type PatRequestClass, patRuleFor } from '../lib/rate-limits.js';
import { parseBearerHeader } from './bearer.js';
import { declareGate } from './declared-gate.js';
import { consumeRateLimit, getClientIp } from './rate-limit.js';

export type PatPrincipal = {
  kind: 'pat';
  /**
   * Who acts with this token: `agent` for one bound to a paired box, else the
   * `users.kind` of the account holding it (`credentials/pat-principal.ts:credentialAgency`).
   */
  agency: ActorAgency;
  agentUserId: string | null;
  userId: string;
  tokenId: string;
  /** The token row's name, which says what core minted it as (`credentials/pat-format.ts`). */
  name: string;
  scopes: readonly string[];
  projectIds: readonly string[] | null;
  boundProjectId: string | null;
  /** The names granted, `['*']` for full access; never empty (`statedPatGrant`). */
  permissions: StatedPatGrant;
  grantEpoch?: number;
  /**
   * The paired box this token was issued to, or `null` for a token a person
   * holds. It is what `requireDevice` and `/ws` resolve a device from now that
   * a device is a registry row rather than a credential (ISS-932).
   */
  deviceId: string | null;
  /** The person this token acts for, where it is not its holder's own (`personalAccessTokens.onBehalfOf`). */
  onBehalfOf: string | null;
  /** The consent an MCP client's OAuth access token was minted for; absent for a personal token. */
  oauthGrantId?: string;
};

export type McpPrincipal = PatPrincipal;

export type PrincipalVars = {
  principal: McpPrincipal;
  patTokenId?: string;
  patRequestClass?: PatRequestClass;
  /** The calls that made a `/mcp` request write-class, for a refusal to name. */
  patRequestWrites?: readonly string[];
};

/**
 * A 401 from `/mcp`, naming where an MCP client finds how to sign in (RFC 9728 §5.1), so a client
 * holding no token starts the browser sign-in rather than asking for a pasted one.
 */
const unauth = (
  c: Context,
  message: string,
  options?: { invalidToken?: boolean; invalidRequest?: boolean },
) => {
  const error = options?.invalidToken
    ? ', error="invalid_token"'
    : options?.invalidRequest
      ? ', error="invalid_request"'
      : '';
  return new HTTPException(401, {
    message,
    cause: {
      code: 'UNAUTHENTICATED',
      wwwAuthenticate: `Bearer realm="forge-mcp"${error}, resource_metadata="${resourceMetadataUrl(c)}"`,
    },
  });
};

const bucketKey = (tokenId: string, requestClass: PatRequestClass) => `${tokenId}:${requestClass}`;

/**
 * Throttle map for `pat.used` WS events: at most once per token per minute, since MCP
 * clients can call at many Hz; the audit log keeps the per-request history.
 */
const patUsedLastEmit = new Map<string, number>();
const PAT_USED_THROTTLE_MS = 60 * 1000;
const patUsedPushes = background();

/**
 * Drop in-process throttle state for a token id. Called from PAT revoke /
 * rotate paths so the map stays bounded by active-PAT count rather than
 * lifetime-PAT count. The token's rate-limit rows live in Postgres and expire there.
 */
export function forgetPatThrottle(tokenId: string): void {
  patUsedLastEmit.delete(tokenId);
}

function maybeEmitPatUsed(tokenId: string, userId: string): void {
  const now = Date.now();
  const last = patUsedLastEmit.get(tokenId);
  if (last && now - last < PAT_USED_THROTTLE_MS) return;
  patUsedLastEmit.set(tokenId, now);
  patUsedPushes.start(
    () => tokenChanged({ userId, tokenId, change: 'used', ts: new Date(now).toISOString() }),
    (err: unknown) => logger.warn({ err, tokenId }, 'pat.used: the push was not written'),
  );
}

/**
 * Verify a `forge_pat_*` token and charge it against its rate limit, or
 * return null when the token does not resolve. Throws 429 when the token is
 * over its ceiling.
 *
 * Shared with `requireAuth()` in `middleware/auth.ts`, which authenticates the
 * same tokens on the REST data plane. Extracted rather than copied so every
 * surface that accepts a PAT charges the SAME pair of buckets: the ceiling a
 * token owner reads in `X-RateLimit-Limit` is one number per class, not one
 * per surface.
 *
 * `requestClass` is which of the two budgets this request spends, decided by
 * the caller because only it knows: REST reads it off the HTTP method and the reads list
 * (`pat-rest-surface.ts:patLevelFor`), `/mcp` off the JSON-RPC envelope
 * (`mcp/request-class.ts`).
 */
export async function authenticatePat(
  c: Context,
  token: string,
  requestClass: PatRequestClass,
  onVerified?: () => void,
): Promise<PatPrincipal | null> {
  const verified = await verifyPat(token);
  if (!verified) return null;
  onVerified?.();
  const { row } = verified;
  const principal = patPrincipalOf(verified);

  const rule = patRuleFor(requestClass);
  const outcome = await consumeRateLimit(
    bucketKey(row.id, requestClass),
    row.rateLimitMax ?? rule.max,
    rule.windowMs,
  );
  c.header('X-RateLimit-Limit', String(outcome.max));
  c.header('X-RateLimit-Remaining', String(outcome.remaining));
  c.header('X-RateLimit-Reset', String(Math.ceil((Date.now() + outcome.resetMs) / 1000)));
  c.header('X-RateLimit-Scope', requestClass);
  if (!outcome.allowed) {
    if (outcome.firstRejectionInWindow) {
      writeMcpAudit({
        userId: row.userId,
        tokenId: row.id,
        deviceId: null,
        tool: 'rate_limit',
        action: `${c.req.method} ${c.req.path}`,
        resultCode: 'rate_limited',
        ip: getClientIp(c) ?? null,
        userAgent: c.req.header('user-agent') ?? null,
      });
    }
    const retryAfterSeconds = Math.max(1, Math.ceil(outcome.resetMs / 1000));
    const windowSeconds = Math.ceil(outcome.windowMs / 1000);
    c.header('Retry-After', String(retryAfterSeconds));
    throw new HTTPException(429, {
      message:
        `rate limit exceeded: ${outcome.max} ${requestClass} request(s) per ` +
        `${windowSeconds}s on this token — retry after ${retryAfterSeconds}s`,
      cause: {
        code: 'RATE_LIMITED',
        details: {
          retryAfterSeconds,
          windowSeconds,
          limit: outcome.max,
          remaining: outcome.remaining,
          scope: requestClass,
        },
      },
    });
  }

  touchPatUsage(row.id, getClientIp(c));
  maybeEmitPatUsed(row.id, row.userId);
  return principal;
}

const NOT_A_PAT_REFUSAL =
  'this is not a Forge personal access token — those start with `forge_pat_`; create one ' +
  'under Settings → API Tokens and paste it whole after `Bearer `. If this is a runner box: ' +
  'device tokens no longer authenticate /mcp — an agent session presents its own ' +
  '`job:`/`session:` token, minted by core and written into the job MCP config by ' +
  'forge-runner. A runner box seeing this needs a newer forge-runner binary; the device ' +
  'token still authenticates /ws and the device REST routes.';

/**
 * A value that starts like a personal access token but is not a whole one: telling its holder it
 * is no Forge token contradicts what they see, and the runner advice does not apply to it.
 */
const CUT_PAT_REFUSAL =
  'this starts with `forge_pat_` but is not a whole personal access token, which reads ' +
  '`forge_pat_<dev|stg|prd>_` followed by 64 hex characters: it was cut, padded, or is a ' +
  'placeholder. Paste the whole token created under Settings → API Tokens after `Bearer `.';

/** A token wrapped in angle brackets is a snippet's placeholder nobody replaced (ISS-1175). */
const PLACEHOLDER_TOKEN = /^<[^<>]*>$/;

const placeholderRefusal = (token: string) =>
  `the Authorization header still holds the placeholder ${token} — replace it, angle brackets ` +
  'included, with a personal access token created under Settings → API Tokens (it starts ' +
  'with `forge_pat_`), keeping `Bearer ` in front of it.';

export const requirePat = (): MiddlewareHandler<{ Variables: PrincipalVars }> => {
  return declareGate('requirePat', async (c, next) => {
    const parsed = parseBearerHeader(c);
    if (parsed.kind === 'absent') throw unauth(c, 'authentication required');
    if (parsed.kind === 'malformed')
      throw unauth(c, 'invalid authorization header', { invalidRequest: true });
    const token = parsed.token;

    if (PLACEHOLDER_TOKEN.test(token))
      throw unauth(c, placeholderRefusal(token), { invalidToken: true });
    if (!isPatLike(token)) {
      const refusal = token.startsWith('forge_pat_') ? CUT_PAT_REFUSAL : NOT_A_PAT_REFUSAL;
      throw unauth(c, refusal, { invalidToken: true });
    }

    const requestClass = c.get('patRequestClass') ?? 'write';
    const principal = await authenticatePat(c, token, requestClass);
    if (!principal) {
      const refusal = isPatValid(token) ? 'invalid personal access token' : CUT_PAT_REFUSAL;
      throw unauth(c, refusal, { invalidToken: true });
    }
    if (requestClass === 'write' && !principal.scopes.includes('write')) {
      const calls = c.get('patRequestWrites') ?? [];
      // an OAuth client's way out is its own sign-in, not a personal token (the ISS-538 judge, 2026-11-02)
      const wayOut = principal.oauthGrantId
        ? 'sign in again from your MCP client and allow write on the consent page, or send only reads with this one'
        : "create a token with 'write' ticked under Settings → API Tokens, or send only reads with this one";
      throw new HTTPException(403, {
        message:
          `this token lacks the 'write' scope, and this /mcp request writes` +
          `${calls.length > 0 ? ` (${calls.join(', ')})` : ''} — ${wayOut}`,
        cause: { code: 'INSUFFICIENT_SCOPE', details: { scope: 'write', calls } },
      });
    }
    c.set('patTokenId', principal.tokenId);
    c.set('principal', principal);
    await next();
  });
};
