import argon2 from 'argon2';
import { and, desc, eq, type InferSelectModel, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { personalAccessTokens, tokenFenceChanges, type UserKind, users } from '../db/schema.js';
import { lockXact } from '../lib/advisory-lock.js';
import { background } from '../lib/background.js';
import { env, LEGACY_PAT_PEPPER } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import {
  generatePatPlaintext,
  isPatValid,
  PAT_PREFIX_LEN,
  patEnvForNodeEnv,
  patPrefixOf,
} from './pat-format.js';
import { patIsLive } from './pat-live.js';
import {
  PAT_EXPLICIT_PERMISSIONS,
  patGrantIsStated,
  type StatedPatGrant,
} from './pat-permissions.js';
import { tokenFence } from './token-fence.js';

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

type Pat = InferSelectModel<typeof personalAccessTokens>;

export { patIsLive } from './pat-live.js';

interface MintPatInput {
  userId: string;
  name: string;
  scopes?: string[] | undefined;
  projectIds?: string[] | null | undefined;
  boundProjectId?: string | null | undefined;
  /** What this token may reach: the names, or `PAT_GRANT_ALL` for the whole menu. */
  permissions: StatedPatGrant;
  /** The menu epoch this token's reach is fixed at; omitted, it is 1, the narrowest. */
  grantEpoch?: number | undefined;
  /** The paired box this token is issued to — see `devices/credential.ts`. */
  deviceId?: string | null | undefined;
  expiresAt?: Date | null | undefined;
  rateLimitMax?: number | null | undefined;
  /** The person this token acts for when it is not its holder's own — see `personalAccessTokens.onBehalfOf`. */
  onBehalfOf?: string | null | undefined;
}

interface MintedPat {
  row: Pat;
  plaintext: string;
}

/** The configured pepper; outside a deployed env (lib/env.ts refuses one without it) the legacy one stands in. */
function patPepper(): string {
  return env.PAT_PEPPER ?? LEGACY_PAT_PEPPER;
}

/** The legacy pepper a hash may still verify under, or null when it is the configured one. */
function legacyPepperFallback(): string | null {
  return patPepper() === LEGACY_PAT_PEPPER ? null : LEGACY_PAT_PEPPER;
}

/** Hash a plaintext PAT with the configured pepper. */
async function hashPatPlaintext(plaintext: string): Promise<string> {
  return argon2.hash(plaintext + patPepper(), ARGON2_OPTIONS);
}

async function verifiesUnder(hash: string, plaintext: string, pepper: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plaintext + pepper);
  } catch {
    return false;
  }
}

let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash(`__pat_dummy__${patPepper()}__${Date.now()}`, ARGON2_OPTIONS);
  }
  return dummyHashPromise;
}

/**
 * Mint a token. `tx` exists so a caller that must decide the token's FENCE and
 * insert it atomically can do both on one connection (ISS-1093); it defaults to
 * the ambient handle, so every other caller is unchanged.
 */
export async function mintPat(input: MintPatInput, tx: Tx = db): Promise<MintedPat> {
  if (!patGrantIsStated(input.permissions)) {
    throw new Error(`mintPat: token '${input.name}' states no grant; name what it may reach`);
  }
  const plaintext = generatePatPlaintext(patEnvForNodeEnv(env.NODE_ENV));
  const tokenPrefix = plaintext.slice(0, PAT_PREFIX_LEN);
  const tokenHash = await hashPatPlaintext(plaintext);

  const [row] = await tx
    .insert(personalAccessTokens)
    .values({
      userId: input.userId,
      name: input.name,
      tokenHash,
      pepperProven: env.PAT_PEPPER !== undefined,
      tokenPrefix,
      scopes: input.scopes ?? ['read', 'write'],
      projectIds: input.projectIds ?? null,
      boundProjectId: input.boundProjectId ?? null,
      permissions: [...input.permissions],
      grantEpoch: input.grantEpoch ?? 1,
      deviceId: input.deviceId ?? null,
      expiresAt: input.expiresAt ?? null,
      rateLimitMax: input.rateLimitMax ?? null,
      onBehalfOf: input.onBehalfOf ?? null,
    })
    .returning();

  if (!row) throw new Error('mintPat: insert returned no row');
  return { row, plaintext };
}

/**
 * Order the writers that both mean to own the one live token called `name`.
 * The key is the name ALONE, wider than `pat_user_name_uniq`'s `(user_id,
 * name)`: the device credential writers take that name from another HOLDER as
 * well as their own, so a user-scoped key would order them against nothing.
 */
export async function lockPatName(tx: Tx, name: string): Promise<void> {
  await lockXact(tx, 'patName', name);
}

/**
 * Who a live token is revoked for: its holder, the box it was issued to, its name, its holder's name
 * for it, or its holder's family of names (`family` and each `<family> #<n>` beneath it, one steward
 * job's tokens, ISS-1004).
 */
type TokenHolder =
  | { userId: string; name?: string }
  | { userId: string; family: string }
  | { deviceId: string }
  | { deviceIds: readonly string[] }
  | { name: string };

/** Revoke every live token of one holder; answers how many. */
export async function revokeLiveTokens(holder: TokenHolder, tx: Tx = db): Promise<number> {
  if ('deviceIds' in holder && holder.deviceIds.length === 0) return 0;
  const of =
    'family' in holder
      ? and(
          eq(personalAccessTokens.userId, holder.userId),
          or(
            eq(personalAccessTokens.name, holder.family),
            like(personalAccessTokens.name, `${holder.family} #%`),
          ),
        )
      : 'userId' in holder
        ? and(
            eq(personalAccessTokens.userId, holder.userId),
            holder.name === undefined ? undefined : eq(personalAccessTokens.name, holder.name),
          )
        : 'deviceId' in holder
          ? eq(personalAccessTokens.deviceId, holder.deviceId)
          : 'deviceIds' in holder
            ? inArray(personalAccessTokens.deviceId, [...holder.deviceIds])
            : eq(personalAccessTokens.name, holder.name);
  const rows = await tx
    .update(personalAccessTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(of, isNull(personalAccessTokens.revokedAt)))
    .returning({ id: personalAccessTokens.id });
  return rows.length;
}

/**
 * The live token called `name` that a box or its holder carries is superseded, under the name's
 * lock the caller took, before its successor is minted.
 */
export async function supersedeNamedToken(
  tx: Tx,
  name: string,
  holder: { deviceId: string; userId: string },
): Promise<void> {
  await tx
    .update(personalAccessTokens)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(personalAccessTokens.name, name),
        isNull(personalAccessTokens.revokedAt),
        or(
          eq(personalAccessTokens.deviceId, holder.deviceId),
          eq(personalAccessTokens.userId, holder.userId),
        ),
      ),
    );
}

/**
 * Keep the live token named `name` working for a session that still holds it, while a new one is
 * minted under the name: it is renamed `retiredName` (so the partial unique index on live
 * `(user, name)` admits the new one) and its expiry is pulled in to `graceSeconds` from now when that is sooner.
 */
export async function retireNamedToken(
  tx: Tx,
  name: string,
  holder: { deviceId: string; userId: string },
  retired: { retiredName: string; graceSeconds: number },
): Promise<void> {
  await tx
    .update(personalAccessTokens)
    .set({
      name: retired.retiredName,
      expiresAt: sql`LEAST(COALESCE(${personalAccessTokens.expiresAt}, now() + make_interval(secs => ${retired.graceSeconds})), now() + make_interval(secs => ${retired.graceSeconds}))`,
    })
    .where(
      and(
        eq(personalAccessTokens.name, name),
        isNull(personalAccessTokens.revokedAt),
        or(
          eq(personalAccessTokens.deviceId, holder.deviceId),
          eq(personalAccessTokens.userId, holder.userId),
        ),
      ),
    );
}

/** Revoke the live tokens retired from `name` by {@link retireNamedToken}. */
export async function revokeRetiredTokens(tx: Tx, retiredPrefix: string): Promise<void> {
  await tx
    .update(personalAccessTokens)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        isNull(personalAccessTokens.revokedAt),
        like(personalAccessTokens.name, `${retiredPrefix}%`),
      ),
    );
}
/** A grant with its token-explicit names replaced by `named`, its route grant kept as it was. */
function grantNaming(permissions: StatedPatGrant, named: readonly string[]): string[] {
  const routes = permissions.filter(
    (p) => !(PAT_EXPLICIT_PERMISSIONS as readonly string[]).includes(p),
  );
  return [...new Set([...routes, ...named])];
}

/**
 * Every live token of one holder names exactly `named` among its token-explicit permissions;
 * answers how many. A token left naming nothing reaches nothing and is revoked, and one stating no
 * grant is left as it is: refused at every door, and regranting it would hand it a reach nobody
 * chose.
 */
export async function regrantLiveTokens(
  tx: Tx,
  userId: string,
  named: readonly string[],
): Promise<number> {
  const live = await tx
    .select({ id: personalAccessTokens.id, permissions: personalAccessTokens.permissions })
    .from(personalAccessTokens)
    .where(and(eq(personalAccessTokens.userId, userId), patIsLive()));
  let regranted = 0;
  for (const token of live) {
    if (!patGrantIsStated(token.permissions)) continue;
    const permissions = grantNaming(token.permissions, named);
    await tx
      .update(personalAccessTokens)
      .set(permissions.length > 0 ? { permissions } : { revokedAt: sql`now()` })
      .where(eq(personalAccessTokens.id, token.id));
    regranted += 1;
  }
  return regranted;
}

export interface VerifiedPat {
  row: Pat;
  /**
   * The kind of the principal the token belongs to. Read here so the one place
   * a PAT principal is built can answer `agency` from WHO holds the token.
   */
  ownerKind: UserKind;
}

/**
 * Verify a plaintext PAT.
 *
 * Returns the matching row when verification succeeds, otherwise null.
 * Iterates ALL candidate rows even after the first match so the verification
 * latency does not depend on the position of the matching row.
 */
export async function verifyPat(plaintext: unknown): Promise<VerifiedPat | null> {
  if (typeof plaintext !== 'string') return null;
  if (!isPatValid(plaintext)) return null;

  const prefix = patPrefixOf(plaintext);
  const rows = await db
    .select({ pat: personalAccessTokens, ownerKind: users.kind })
    .from(personalAccessTokens)
    .innerJoin(users, eq(users.id, personalAccessTokens.userId))
    .where(and(eq(personalAccessTokens.tokenPrefix, prefix), patIsLive()));

  const legacy = legacyPepperFallback();
  if (rows.length === 0) {
    // As many verifications as a wrong token under a known prefix costs, so latency does not say
    // whether the prefix exists.
    await verifiesUnder(await getDummyHash(), plaintext, patPepper());
    if (legacy !== null) await verifiesUnder(await getDummyHash(), plaintext, legacy);
    return null;
  }

  let matched: VerifiedPat | null = null;
  let matchedUnderLegacy = false;
  for (const row of rows) {
    let ok = await verifiesUnder(row.pat.tokenHash, plaintext, patPepper());
    let viaLegacy = false;
    if (!ok && legacy !== null) {
      viaLegacy = await verifiesUnder(row.pat.tokenHash, plaintext, legacy);
      ok = viaLegacy;
    }
    if (ok && matched === null) {
      matched = { row: row.pat, ownerKind: row.ownerKind };
      matchedUnderLegacy = viaLegacy;
    }
  }

  if (matched !== null && legacy !== null) {
    matched = await provePatPepper(matched, plaintext, matchedUnderLegacy);
  }
  return matched;
}

/**
 * A token that verified: one that matched only under the legacy pepper is rehashed under the
 * configured one in the same request; one that matched under the configured pepper is marked proven.
 */
async function provePatPepper(
  matched: VerifiedPat,
  plaintext: string,
  underLegacy: boolean,
): Promise<VerifiedPat> {
  if (!underLegacy && matched.row.pepperProven) return matched;
  const set = underLegacy
    ? { tokenHash: await hashPatPlaintext(plaintext), pepperProven: true }
    : { pepperProven: true };
  const [row] = await db
    .update(personalAccessTokens)
    .set(set)
    .where(eq(personalAccessTokens.id, matched.row.id))
    .returning();
  if (underLegacy) logger.info({ patId: matched.row.id }, 'pat: rehashed from the legacy pepper');
  return row ? { ...matched, row } : matched;
}

/**
 * Live tokens whose hash is not yet shown to verify under the configured PAT_PEPPER: the measure
 * of the legacy-pepper amnesty, which ends at zero.
 */
export async function countUnprovenPatPeppers(): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(personalAccessTokens)
    .where(and(eq(personalAccessTokens.pepperProven, false), patIsLive()));
  return row?.n ?? 0;
}

/** Boot: the amnesty's count, in the log, while any token is left under it. */
export async function logUnprovenPatPeppers(): Promise<void> {
  const unproven = await countUnprovenPatPeppers();
  if (unproven > 0) {
    logger.warn(
      { unproven },
      'pat: live tokens not yet proven under PAT_PEPPER; each verifies under the legacy pepper until its next use rehashes it (amnesty: .forge/conformance.json $amnesties pat-legacy-pepper)',
    );
  }
}

/**
 * Fire-and-forget update of last_used_at / last_used_ip. Errors are
 * swallowed (logged) — never block the request path on this write.
 */
const touches = background();

export function touchPatUsage(tokenId: string, ip: string | undefined): void {
  touches.start(
    () =>
      db
        .update(personalAccessTokens)
        .set({ lastUsedAt: sql`now()`, lastUsedIp: ip ?? null })
        .where(eq(personalAccessTokens.id, tokenId)),
    (err) => console.warn('[pat] touchPatUsage failed', err),
  );
}

/**
 * Revoke a single PAT belonging to a user. Idempotent — already-revoked
 * PATs return the current row. Returns `null` if no row matched the
 * (id, userId) pair (caller should surface 404 to avoid existence leak).
 */
export async function revokePat(id: string, userId: string): Promise<Pat | null> {
  const [existing] = await db
    .select()
    .from(personalAccessTokens)
    .where(and(eq(personalAccessTokens.id, id), eq(personalAccessTokens.userId, userId)))
    .limit(1);
  if (!existing) return null;
  if (existing.revokedAt) return existing;
  const [updated] = await db
    .update(personalAccessTokens)
    .set({ revokedAt: sql`now()` })
    .where(eq(personalAccessTokens.id, id))
    .returning();
  return updated ?? existing;
}
/**
 * Replace the project fence of one live personal token its holder minted (FB-48), so reaching one
 * more project does not mean a new secret on every box. Null when the token is not the holder's, is
 * revoked, or belongs to a box (a box's reach is core's to set).
 */
/**
 * A personal token's new project list, and the record of the change in the same transaction
 * (FB-48): the token keeps its secret, and `token_fence_changes` keeps who moved its fence and what
 * it reached before and after. Null where the token is not the holder's live personal token.
 */
export async function setPatFence(
  id: string,
  userId: string,
  fence: { projectIds: string[] | null; boundProjectId: string | null },
): Promise<Pat | null> {
  return db.transaction(async (tx) => {
    const live = and(
      eq(personalAccessTokens.id, id),
      eq(personalAccessTokens.userId, userId),
      isNull(personalAccessTokens.revokedAt),
      isNull(personalAccessTokens.deviceId),
    );
    const [before] = await tx.select().from(personalAccessTokens).where(live).for('update');
    if (!before) return null;
    const [updated] = await tx
      .update(personalAccessTokens)
      .set({ projectIds: fence.projectIds, boundProjectId: fence.boundProjectId })
      .where(live)
      .returning();
    if (!updated) return null;
    const was = tokenFence(before);
    await tx.insert(tokenFenceChanges).values({
      tokenId: id,
      userId,
      beforeProjects: was ? [...was] : null,
      afterProjects: [...(tokenFence(updated) ?? [])],
    });
    return updated;
  });
}

/**
 * The live personal access tokens a user holds, for the per-user cap: unrevoked and unexpired
 * (`patIsLive`), and none issued to a box. An expired token, never revoked, holds no seat (ISS-1124).
 */
export async function countActivePatsForUser(userId: string): Promise<number> {
  const rows = await db
    .select({ id: personalAccessTokens.id })
    .from(personalAccessTokens)
    .where(
      and(
        eq(personalAccessTokens.userId, userId),
        isNull(personalAccessTokens.deviceId),
        patIsLive(),
      ),
    );
  return rows.length;
}

/** Every personal access token a user holds, revoked ones included, newest first. */
export async function listPatsOf(userId: string) {
  return db
    .select()
    .from(personalAccessTokens)
    .where(eq(personalAccessTokens.userId, userId))
    .orderBy(desc(personalAccessTokens.createdAt));
}

/** Whether the user holds a live token with this name. */
export async function hasLivePatNamed(userId: string, name: string): Promise<boolean> {
  const [existing] = await db
    .select({ id: personalAccessTokens.id })
    .from(personalAccessTokens)
    .where(
      and(
        eq(personalAccessTokens.userId, userId),
        eq(personalAccessTokens.name, name),
        isNull(personalAccessTokens.revokedAt),
      ),
    )
    .limit(1);
  return existing !== undefined;
}

/** When the user last proved who they are; null when they never have. */
export async function lastFreshAuthAt(userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: users.lastFreshAuthAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.at ?? null;
}
