import { JOB_ACT_HEADER } from '@forge/contracts/jobs';
import type { ActorAgency } from '@forge/contracts/permissions';
import { RUN_CONTEXT_RUN_HEADER, RUN_CONTEXT_SEAT_HEADER } from '@forge/contracts/run-context';
import { eq } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { clearSessionCookies } from '../credentials/cookie.js';
import { verifyDeviceCredential } from '../credentials/device-credential.js';
import { verifyUserToken } from '../credentials/jwt.js';
import { isPatLike } from '../credentials/pat-format.js';
import {
  type NamedRun,
  openActSettlement,
  runWithPatScope,
  settleActs,
} from '../credentials/pat-scope.js';
import { callerSeatOf, runNamedByCall } from '../credentials/ports.js';
import { db } from '../db/client.js';
import { users } from '../db/schema.js';
import { readPresentedCredential } from './bearer.js';
import { admitChatWrite } from './chat-write-hold.js';
import { declareGate } from './declared-gate.js';
import { recordingPatAct } from './pat-act-record.js';
import { beginPatRequest, scopeForMethod } from './pat-rest-surface.js';
import { admitPluginVersion } from './plugin-version.js';
import type { PatPrincipal } from './require-pat.js';

export type AuthVars = {
  userId: string;
  deviceId?: string;
  principal?: 'user' | 'device' | 'pat';
  /**
   * Whether the credential this request arrived on is a person's or an
   * agent's, set by every branch of every door below. A session JWT is a
   * person at a keyboard; a token bound to a paired box is that box's, so an
   * agent's; any other token carries its holder's `users.kind`.
   */
  agency?: ActorAgency;
  /** The paired box a token is bound to, which marks a write made with it as that box's. */
  patDeviceId?: string;
  agentUserId?: string;
  patTokenId?: string;
  /** The person the token acts for (`personalAccessTokens.onBehalfOf`). */
  onBehalfOf?: string;
  /** The caller arrived on a `forge_auth` session cookie rather than a header token. */
  sessionCookie?: boolean;
};

/** The request's actor, with the credential it arrived on and whom that credential acts for. */
export function restActor(c: Context<{ Variables: RestActorVars }>): {
  type: 'user';
  id: string;
  agency: ActorAgency;
  tokenId: string | null;
  onBehalfOf: string | null;
} {
  return {
    type: 'user',
    id: c.get('userId'),
    agency: restAgency(c),
    tokenId: c.get('patTokenId') ?? null,
    onBehalfOf: c.get('onBehalfOf') ?? null,
  };
}

type RestActorVars = {
  userId: string;
  agency?: ActorAgency;
  principal?: 'user' | 'device' | 'pat';
  patTokenId?: string;
  onBehalfOf?: string;
};

/**
 * The agency the door established for this request.
 *
 * Every branch of every gate in this file sets it,
 * so an absent value is a route reached through no gate at all rather than a
 * caller whose kind could not be worked out — and it is refused by name rather
 * than guessed, because a guess here is what wrote every person's issue as an
 * agent's until ISS-1137.
 */
function restAgency(c: Context<{ Variables: RestActorVars }>): ActorAgency {
  const agency = c.get('agency');
  if (!agency) {
    throw new Error(
      'restActor: no agency on this request — the route was reached without requireAuth() or ' +
        'requireUserOrDevice(), and who is writing cannot be answered from ' +
        'the request alone. Mount one of those gates on it.',
    );
  }
  return agency;
}

export function restAuthored(c: Context<{ Variables: RestActorVars }>): 'human' | 'agent' {
  return restActor(c).agency;
}

/**
 * The REST data plane's gate: a user JWT (web/desktop) or a Personal Access
 * Token (the `forge-runner api` CLI, and any agent holding one).
 *
 * A PAT resolves to its owner's `userId`, which on its own would widen a
 * project-scoped token into an account-scoped one. {@link beginPatRequest} is
 * what stops that.
 */
async function admitPat(
  c: Context<{ Variables: AuthVars }>,
  token: string,
  next: () => Promise<void>,
): Promise<void> {
  const { principal, scope } = await beginPatRequest(c, token);
  c.set('userId', principal.userId);
  c.set('principal', 'pat');
  c.set('agency', principal.agency);
  if (principal.agentUserId) c.set('agentUserId', principal.agentUserId);
  c.set('patTokenId', principal.tokenId);
  if (principal.deviceId) c.set('patDeviceId', principal.deviceId);
  if (principal.onBehalfOf) c.set('onBehalfOf', principal.onBehalfOf);
  admitPluginVersion(
    c,
    principal.deviceId
      ? { kind: 'device', id: principal.deviceId }
      : { kind: 'token', id: principal.tokenId },
  );
  const asked = runOfWrite(c, principal);
  const run = asked ? await asked : undefined;
  const seat = await callerSeatOf(principal, {
    job: c.req.header(JOB_ACT_HEADER),
    run: c.req.header(RUN_CONTEXT_RUN_HEADER),
    seat: c.req.header(RUN_CONTEXT_SEAT_HEADER),
  });
  const scoped =
    seat || run ? { ...scope, ...(seat ? { seat } : {}), ...(run ? { run } : {}) } : scope;
  openActSettlement(scoped);
  return runWithPatScope(scoped, async () => {
    let made = false;
    try {
      // a chat credential's write is held, passed or refused here, before any route sees it (REQ-30 BC-4)
      await admitChatWrite(c);
      await recordingPatAct(c, principal, next);
      made = c.res.status < 400;
    } finally {
      await settleActs(scoped, made);
    }
  });
}

const USER_TOKEN_VAR = 'userTokenResolution';

type UserClaims = Awaited<ReturnType<typeof verifyUserToken>>;

/**
 * The session token's claims, verified once per request: a request under `/api/projects` passes
 * every router mounted there, each gating with its own `requireAuth()`, and the revocation read
 * each verify makes answers the same for all of them. A PAT is memoised the same way
 * (`pat-rest-surface.ts:beginPatRequest`).
 */
async function userClaimsOf(c: Context, token: string): Promise<UserClaims> {
  const cached = c.get(USER_TOKEN_VAR) as { token: string; claims: UserClaims } | undefined;
  if (cached && cached.token === token) return cached.claims;
  const claims = await verifyUserToken(token);
  c.set(USER_TOKEN_VAR, { token, claims });
  return claims;
}

const invalidToken = () =>
  new HTTPException(401, { message: 'invalid token', cause: { code: 'INVALID_TOKEN' } });

/**
 * A session cookie that no longer opens a session — expired, signed by another instance, issued
 * before a logout, or naming an account that is gone. Named apart from a bad header token's
 * INVALID_TOKEN, because the remedy is the person's, not the integration's: sign in again. The
 * answer clears both session cookies, so the dead one is not sent with every load after it.
 */
export function sessionEnded(c: Context): HTTPException {
  clearSessionCookies(c);
  return new HTTPException(401, {
    message: 'your session has ended; sign in again',
    cause: { code: 'SESSION_EXPIRED' },
  });
}

/**
 * The first presented session cookie that verifies. Every one is tried in the order the browser
 * sent them, so a stale cookie beside a live one — a sibling instance's on the parent domain, an
 * older path — never decides who the caller is.
 */
async function sessionClaimsOf(c: Context, sessions: readonly string[]): Promise<UserClaims> {
  for (const token of sessions) {
    try {
      return await userClaimsOf(c, token);
    } catch {}
  }
  throw sessionEnded(c);
}

async function claimsOf(c: Context, token: string): Promise<UserClaims> {
  try {
    return await userClaimsOf(c, token);
  } catch {
    throw invalidToken();
  }
}

const NO_BOX = { deviceId: null, boundProjectId: null, projectIds: null };

function runOfWrite(
  c: Context,
  caller: Pick<PatPrincipal, 'deviceId' | 'boundProjectId' | 'projectIds'>,
): Promise<NamedRun> | undefined {
  const asked = c.req.header(RUN_CONTEXT_RUN_HEADER)?.trim();
  if (!asked || scopeForMethod(c.req.method) === 'read') return undefined;
  return runNamedByCall(caller, asked);
}

function admitUser(c: Context<{ Variables: AuthVars }>, claims: UserClaims): void {
  c.set('userId', claims.sub);
  c.set('principal', 'user');
  c.set('agency', 'human');
  // a person's session is no plugin client; a malformed version it names is still refused
  admitPluginVersion(c, null);
}

export function requireAuth(): MiddlewareHandler<{ Variables: AuthVars }> {
  return declareGate('requireAuth', async (c, next) => {
    const presented = readPresentedCredential(c);

    if (presented.kind === 'cookie') {
      admitUser(c, await sessionClaimsOf(c, presented.sessions));
      c.set('sessionCookie', true);
    } else if (isPatLike(presented.token)) {
      return admitPat(c, presented.token, next);
    } else {
      admitUser(c, await claimsOf(c, presented.token));
    }

    const named = runOfWrite(c, NO_BOX);
    if (named) await named;
    await next();
  });
}

export function requireUserOrDevice(): MiddlewareHandler<{ Variables: AuthVars }> {
  return declareGate('requireUserOrDevice', async (c, next) => {
    const presented = readPresentedCredential(c);

    if (presented.kind === 'cookie') {
      admitUser(c, await sessionClaimsOf(c, presented.sessions));
      c.set('sessionCookie', true);
      const named = runOfWrite(c, NO_BOX);
      if (named) await named;
      await next();
      return;
    }

    const { token } = presented;
    if (!isPatLike(token)) {
      admitUser(c, await claimsOf(c, token));
      const named = runOfWrite(c, NO_BOX);
      if (named) await named;
      await next();
      return;
    }

    // a token core handed a chat is never a box's (`device-credential.ts:readBoxToken`), so it is
    // admitted here as a token and meets the chat write rule like at every other door (REQ-30 BC-4)
    const device = await verifyDeviceCredential(token);
    if (!device) return admitPat(c, token, next);
    c.set('deviceId', device.id);
    c.set('principal', 'device');
    c.set('agency', 'agent');
    admitPluginVersion(c, { kind: 'device', id: device.id });
    const named = runOfWrite(c, { ...NO_BOX, deviceId: device.id });
    if (named) await named;
    await next();
  });
}

/**
 * requireAuth and assertEmailVerified for a browser an outside site sends back. Whoever they admit
 * is admitted exactly as they would admit it; a caller they would refuse is handed to `land`,
 * which redirects to a page that says why. A JSON 401 on the API's own origin is a page nobody
 * reads, and the GitHub callbacks behind it strand an App GitHub has already made (FB-128).
 */
export function requireAuthOrLand(
  land: (c: Context, why: 'no_session' | 'email_unverified') => Response | Promise<Response>,
): MiddlewareHandler<{ Variables: AuthVars }> {
  const auth = requireAuth();
  const verified = assertEmailVerified();
  return declareGate('requireAuthOrLand', async (c, next) => {
    let admitted = false;
    try {
      await auth(c, async () => {
        await verified(c, async () => {
          admitted = true;
          await next();
        });
      });
    } catch (err) {
      if (admitted || !(err instanceof HTTPException)) throw err;
      if (err.status === 401) return land(c, 'no_session');
      if (err.status === 403 && causeCode(err) === 'EMAIL_NOT_VERIFIED') {
        return land(c, 'email_unverified');
      }
      throw err;
    }
  });
}

function causeCode(err: HTTPException): string | null {
  const cause = err.cause as { code?: unknown } | undefined;
  return typeof cause?.code === 'string' ? cause.code : null;
}

/** The columns of the caller's `users` row that an auth gate decides on. */
type AuthUserRow = { email: string; emailVerifiedAt: Date | null };

/**
 * The caller's `users` row, read straight from the database.
 *
 * For a caller with no request to memoise against: the WebSocket
 * `canSubscribe` gate reaches `isPlatformAdmin` outside any Hono context, and
 * has no `c` to hold an answer on.
 */
export async function readAuthUser(userId: string): Promise<AuthUserRow | null> {
  const [row] = await db
    .select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

const AUTH_USER_VAR = 'authUserResolution';

type AuthUserResolution = { userId: string; row: AuthUserRow | null };

export async function authUserRow(c: Context, userId: string): Promise<AuthUserRow | null> {
  const cached = c.get(AUTH_USER_VAR) as AuthUserResolution | undefined;
  if (cached && cached.userId === userId) return cached.row;

  const row = await readAuthUser(userId);
  c.set(AUTH_USER_VAR, { userId, row } satisfies AuthUserResolution);
  return row;
}

export function assertEmailVerified(): MiddlewareHandler<{ Variables: AuthVars }> {
  return declareGate('assertEmailVerified', async (c, next) => {
    if (c.get('principal') === 'device') {
      await next();
      return;
    }
    const row = await authUserRow(c, c.get('userId'));

    if (!row || row.emailVerifiedAt === null) {
      throw new HTTPException(403, {
        message: 'verify email',
        cause: { code: 'EMAIL_NOT_VERIFIED' },
      });
    }

    await next();
  });
}
