/**
 * The credential a provisioned checkout carries in its `.mcp.json`.
 *
 * The box's own device credential cannot serve it: for a human holder it is
 * fenced to no project at all (`projectIds: []`, which `visibleProjectsWhere`
 * turns into `false`), so the entry would authenticate and see nothing. The
 * server mints one per (device × project) instead, being where both the
 * identity the box acts as and that identity's reach are known. It is NARROWER
 * than a hand-pasted token: fenced to one project, named after the pair so it
 * is revocable on its own, and revoked with the device
 * (`revokeDeviceCredentials`).
 *
 * The pane that reads it is the project's master, which is the project's own
 * AGENT: what only that agent may write — a builder run, a link — is refused
 * to a person (`writerRefusal`). So the credential is held by an agent, never
 * by the person who paired the box: a box paired as an agent keeps its agent,
 * and a box paired by a person carries the project's own agent account
 * (`resolveProjectHandle`), handed only by a person holding member or above on
 * that project. One path for every project bound on the box, and each
 * checkout's token reaches its own project alone.
 */

import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, notInArray, or } from 'drizzle-orm';
import {
  lockPatName,
  mintPat,
  retireNamedToken,
  revokeRetiredTokens,
  supersedeNamedToken,
} from '../credentials/pat.js';
import {
  deviceTokenNameFor,
  retiredWorkspaceTokenPrefixFor,
  workspaceTokenNameFor,
} from '../credentials/pat-format.js';
import { PAT_GRANT_EPOCH } from '../credentials/pat-permissions.js';
import { db } from '../db/client.js';
import {
  agentSessions,
  personalAccessTokens,
  terminalAgentSessionStatuses,
  users,
} from '../db/schema.js';
import { effectiveProjectRole } from '../lib/authz.js';
import { agentCredentialGrant, holds } from '../permissions/index.js';
import { devicesPorts } from './ports.js';
import { refuseDevice } from './refusals.js';

/**
 * Who the box acts as: the holder of its live device credential, which is the
 * approving person or — when it was paired as one — the agent. Null when the
 * device has no live credential, in which case it could not be asking.
 */
export async function deviceHolderUserId(deviceId: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: personalAccessTokens.userId })
    .from(personalAccessTokens)
    .where(
      and(
        eq(personalAccessTokens.deviceId, deviceId),
        eq(personalAccessTokens.name, deviceTokenNameFor(deviceId)),
        isNull(personalAccessTokens.revokedAt),
      ),
    )
    .limit(1);
  return row?.userId ?? null;
}

/**
 * Whom a box's pane acts as on one project: the holder of the live credential that project's checkout
 * carries, which the pane's `forge-runner api` and `forge` CLI borrow for every write. A box paired as
 * an agent carries that agent; one paired by a person carries the project's own agent, never the
 * person (`workspaceHolderFor`), so the device credential's holder is not it. Null where the checkout
 * carries no live credential: then what the pane writes as is not known here (ISS-590).
 */
export async function workspaceHolderUserId(
  deviceId: string,
  projectId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ userId: personalAccessTokens.userId })
    .from(personalAccessTokens)
    .where(
      and(
        eq(personalAccessTokens.deviceId, deviceId),
        eq(personalAccessTokens.name, workspaceTokenNameFor(deviceId, projectId)),
        isNull(personalAccessTokens.revokedAt),
        or(isNull(personalAccessTokens.expiresAt), gt(personalAccessTokens.expiresAt, new Date())),
      ),
    )
    .limit(1);
  return row?.userId ?? null;
}

/** How long a retired checkout token outlives its re-mint at most: a session lives for days, not weeks. */
const RETIRED_TOKEN_GRACE_S = 7 * 24 * 60 * 60;

/**
 * Mint this device's credential for one project's checkout, superseding the
 * previous one. A PAT's plaintext exists only at mint, so a delivery that has
 * to carry the token mints a fresh one rather than reading the old back.
 *
 * Revoke and mint are ONE transaction under an advisory lock on the token name
 * (ISS-1184), which buys two things. A mint that fails leaves the checkout the
 * credential it had, rather than a revoked one and nothing to replace it. And
 * two requests for the same checkout — the ninety-second sweep meeting a
 * `provision.request` — are ordered, which is the one way `pat_user_name_uniq`
 * can still refuse a mint now that it is partial on `revoked_at is null`.
 */
export async function issueWorkspaceCredential(args: {
  deviceId: string;
  projectId: string;
  holderUserId: string;
}): Promise<string> {
  const name = workspaceTokenNameFor(args.deviceId, args.projectId);
  return db.transaction(async (tx) => {
    await lockPatName(tx, name);
    const [parent] = await tx
      .select({ holder: personalAccessTokens.userId })
      .from(personalAccessTokens)
      .where(
        and(
          eq(personalAccessTokens.deviceId, args.deviceId),
          eq(personalAccessTokens.name, deviceTokenNameFor(args.deviceId)),
          isNull(personalAccessTokens.revokedAt),
        ),
      )
      .limit(1);
    const holder = { deviceId: args.deviceId, userId: args.holderUserId };
    // A session already running on this checkout holds the token it started with (its process
    // carries it; rewriting the checkout's file cannot reach it), so revoking that token here was
    // what refused the live master `INVALID_TOKEN` after a grant-epoch re-mint (ISS-1584). While a
    // session is live the earlier token is kept under a retired name, expiring on its own bound;
    // with none, every earlier one is revoked as before. The session's end revokes them
    // (`agent-sessions/retired-checkout-tokens.ts`); the expiry is only the outer bound.
    const retiredPrefix = retiredWorkspaceTokenPrefixFor(args.deviceId, args.projectId);
    const [live] = await tx
      .select({ id: agentSessions.id })
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.deviceId, args.deviceId),
          eq(agentSessions.projectId, args.projectId),
          notInArray(agentSessions.status, [...terminalAgentSessionStatuses]),
        ),
      )
      .limit(1);
    if (live) {
      await retireNamedToken(tx, name, holder, {
        retiredName: `${retiredPrefix}${randomUUID()}`,
        graceSeconds: RETIRED_TOKEN_GRACE_S,
      });
    } else {
      await supersedeNamedToken(tx, name, holder);
      await revokeRetiredTokens(tx, retiredPrefix);
    }

    const { plaintext } = await mintPat(
      {
        userId: args.holderUserId,
        name,
        scopes: ['read', 'write'],
        permissions: await agentCredentialGrant(args.holderUserId, tx),
        projectIds: [args.projectId],
        deviceId: args.deviceId,
        // core mints the checkout's credential itself, at the menu's current epoch on every claim and
        // renew (ISS-1577), not at the epoch of the pairing that authorised the box: a box paired at 2
        // left every master refused `PAT_GRANT_PREDATES_ROUTE` on /api/cases (5)
        grantEpoch: PAT_GRANT_EPOCH,
        onBehalfOf: parent && parent.holder !== args.holderUserId ? parent.holder : null,
      },
      tx,
    );
    return plaintext;
  });
}

// A master pane is its project's agent, so the checkout carries the agent's identity; a person hands it only holding project.write.
/**
 * Who a checkout's credential is held by: the device's holder where that is an
 * agent, and the project's own agent where it is a person entitled to hand it.
 */
async function workspaceHolderFor(args: {
  deviceHolderUserId: string;
  projectId: string;
}): Promise<string> {
  const [holder] = await db
    .select({ kind: users.kind })
    .from(users)
    .where(eq(users.id, args.deviceHolderUserId))
    .limit(1);
  if (!holder) {
    throw refuseDevice(
      'WORKSPACE_HOLDER_REFUSED',
      `the device's holder ${args.deviceHolderUserId} is not a user, so no credential is minted for project ${args.projectId}'s checkout`,
    );
  }
  if (holder.kind === 'agent') return args.deviceHolderUserId;
  const access = await effectiveProjectRole(args.deviceHolderUserId, args.projectId);
  if (!access || !holds(access, 'project.write')) {
    throw refuseDevice(
      'WORKSPACE_HOLDER_REFUSED',
      `person ${args.deviceHolderUserId} paired this box and holds ${access?.role ?? 'no role'} on project ${args.projectId}; its checkout's credential acts as the project's own agent, which only a holder of project.write hands a box. A project admin raises their role, or the box is paired as an agent of the project`,
    );
  }
  return db.transaction((tx) => devicesPorts().projectHandleUserId(tx, args.projectId));
}

/** The credential a provisioned checkout carries: held by {@link workspaceHolderFor}, minted by {@link issueWorkspaceCredential}. */
export async function issueCheckoutCredential(args: {
  deviceId: string;
  projectId: string;
  holderUserId: string;
}): Promise<string> {
  const holderUserId = await workspaceHolderFor({
    deviceHolderUserId: args.holderUserId,
    projectId: args.projectId,
  });
  return issueWorkspaceCredential({ ...args, holderUserId });
}
