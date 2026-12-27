import type {
  ExposedTokenView,
  TokenExposureAct,
  TokenExposureAnswer,
  TokenExposureEventView,
  TokenExposureRefusalCode,
  TokenExposureResult,
} from '@forge/contracts/token-exposure';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { patsByPrefix, revokePat } from '../credentials/pat.js';
import { isPatLike, PAT_PREFIX_LEN } from '../credentials/pat-format.js';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { organizationMembers, projectMembers } from '../db/schema-permissions.js';
import { projects } from '../db/schema-projects.js';
import { tokenExposureEvents } from '../db/schema-token-exposure.js';
import { refuser } from '../lib/refusal.js';

const refuse = refuser<TokenExposureRefusalCode>('TOKEN_PREFIX_SHAPE');

type Pat = Awaited<ReturnType<typeof patsByPrefix>>[number];

function assertPrefix(prefix: string): void {
  const tag = /^forge_pat_(dev|stg|prd)_/.exec(prefix)?.[0];
  if (!tag || !isPatLike(prefix) || prefix.length <= tag.length || prefix.length > PAT_PREFIX_LEN) {
    // the value is never echoed: what was sent may be a whole token
    throw refuse(
      'TOKEN_PREFIX_SHAPE',
      `send the token's first characters only: \`forge_pat_<dev|stg|prd>_\` and at least one more, ${PAT_PREFIX_LEN} at most`,
      '/prefix',
    );
  }
}

// a fenced token is the org's by its fence alone; an unfenced one by its account's membership (REQ-131 BC-4)
async function ofOrg(orgId: string, tokens: readonly Pat[]): Promise<Pat[]> {
  if (tokens.length === 0) return [];
  const holders = [...new Set(tokens.map((t) => t.userId))];
  const [own, inOrg, inProjects] = await Promise.all([
    db.select({ id: projects.id }).from(projects).where(eq(projects.orgId, orgId)),
    db
      .select({ userId: organizationMembers.userId })
      .from(organizationMembers)
      .where(
        and(eq(organizationMembers.orgId, orgId), inArray(organizationMembers.userId, holders)),
      ),
    db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(and(eq(projects.orgId, orgId), inArray(projectMembers.userId, holders))),
  ]);
  const projectIds = new Set(own.map((p) => p.id));
  const members = new Set([...inOrg, ...inProjects].map((m) => m.userId));
  return tokens.filter((t) => {
    const fence = t.boundProjectId ? [t.boundProjectId] : t.projectIds;
    return fence ? fence.some((id) => projectIds.has(id)) : members.has(t.userId);
  });
}

async function match(orgId: string, prefix: string) {
  const reached = await ofOrg(orgId, await patsByPrefix(prefix));
  const live = reached.filter((t) => !t.revokedAt);
  if (live.length > 1) return { token: null, matches: live.length };
  return { token: live[0] ?? reached.at(-1) ?? null, matches: live.length };
}

async function viewOf(token: Pat): Promise<ExposedTokenView> {
  const [account] = await db
    .select({ name: users.displayName, email: users.email })
    .from(users)
    .where(eq(users.id, token.userId))
    .limit(1);
  return {
    id: token.id,
    name: token.name,
    prefix: token.tokenPrefix,
    account: {
      id: token.userId,
      name: account?.name ?? account?.email ?? token.userId,
      email: account?.email ?? null,
    },
    createdAt: token.createdAt.toISOString(),
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
    revokedAt: token.revokedAt?.toISOString() ?? null,
  };
}

export async function actOnExposedToken(input: {
  orgId: string;
  actorId: string;
  prefix: string;
  act: TokenExposureAct;
}): Promise<TokenExposureAnswer> {
  const { orgId, actorId, prefix, act } = input;
  assertPrefix(prefix);
  const { token, matches } = await match(orgId, prefix);
  let found = token;
  let result: TokenExposureResult = matches > 1 ? 'ambiguous' : 'no_match';
  if (token) {
    result = act === 'lookup' ? 'found' : token.revokedAt ? 'already_revoked' : 'revoked';
    if (result === 'revoked') found = (await revokePat(token.id, token.userId)) ?? token;
  }
  await db.insert(tokenExposureEvents).values({
    orgId,
    actorId,
    act,
    result,
    prefix,
    tokenId: found?.id ?? null,
    accountId: found?.userId ?? null,
  });
  return { result, token: found ? await viewOf(found) : null, matches };
}

export async function readTokenExposureEvents(
  orgId: string,
): Promise<{ events: TokenExposureEventView[] }> {
  const rows = await db
    .select()
    .from(tokenExposureEvents)
    .where(eq(tokenExposureEvents.orgId, orgId))
    .orderBy(desc(tokenExposureEvents.at))
    .limit(200);
  return {
    events: rows.map((r) => ({
      id: r.id,
      act: r.act,
      result: r.result,
      prefix: r.prefix,
      actor: r.actorId,
      tokenId: r.tokenId,
      accountId: r.accountId,
      at: r.at.toISOString(),
    })),
  };
}
