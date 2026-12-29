import argon2 from 'argon2';
import {
  and,
  desc,
  eq,
  type InferSelectModel,
  inArray,
  isNotNull,
  isNull,
  like,
  or,
  sql,
} from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { personalAccessTokens, tokenFenceChanges, type UserKind, users } from '../db/schema.js';
import { lockXact } from '../lib/advisory-lock.js';
import { background } from '../lib/background.js';
import { env, LEGACY_PAT_PEPPER } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import {
  AGENT_TOKEN_NAME_PREFIX,
  generatePatPlaintext,
  isDeviceTokenOf,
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
  permissions: StatedPatGrant;
  grantEpoch?: number | undefined;
  deviceId?: string | null | undefined;
  expiresAt?: Date | null | undefined;
  rateLimitMax?: number | null | undefined;
  onBehalfOf?: string | null | undefined;
}

interface MintedPat {
  row: Pat;
  plaintext: string;
}

function patPepper(): string {
  return env.PAT_PEPPER ?? LEGACY_PAT_PEPPER;
}

function legacyPepperFallback(): string | null {
  return patPepper() === LEGACY_PAT_PEPPER ? null : LEGACY_PAT_PEPPER;
}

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

// the key is the name ALONE, wider than `pat_user_name_uniq`: device credential writers take that name from another HOLDER too
export async function lockPatName(tx: Tx, name: string): Promise<void> {
  await lockXact(tx, 'patName', name);
}

type TokenHolder =
  | { userId: string; name?: string }
  | { userId: string; family: string }
  | { deviceId: string }
  | { deviceIds: readonly string[] }
  | { name: string };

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
function grantNaming(permissions: StatedPatGrant, named: readonly string[]): string[] {
  const routes = permissions.filter(
    (p) => !(PAT_EXPLICIT_PERMISSIONS as readonly string[]).includes(p),
  );
  return [...new Set([...routes, ...named])];
}

// a token left naming nothing is revoked; one stating no grant is left as is, since regranting it would hand it a reach nobody chose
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

/** A fence as a token row stores it: one project bound, or a list (an empty one reaches nothing). */
export interface StoredFence {
  boundProjectId: string | null;
  projectIds: string[] | null;
}

const sameReach = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  a === null || b === null
    ? a === b
    : a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * The agents holding a live box credential (`device:<id>` on that box), on one box or on every box.
 * A person's box credential is fenced to what that person chose and is never re-fenced.
 */
export async function liveBoxCredentialHolders(tx: Tx, deviceId?: string): Promise<string[]> {
  const rows = await tx
    .select({
      userId: personalAccessTokens.userId,
      name: personalAccessTokens.name,
      deviceId: personalAccessTokens.deviceId,
    })
    .from(personalAccessTokens)
    .innerJoin(users, eq(users.id, personalAccessTokens.userId))
    .where(
      and(
        eq(users.kind, 'agent'),
        patIsLive(),
        deviceId === undefined
          ? isNotNull(personalAccessTokens.deviceId)
          : eq(personalAccessTokens.deviceId, deviceId),
      ),
    );
  return [
    ...new Set(rows.filter((r) => isDeviceTokenOf(r.name, r.deviceId)).map((r) => r.userId)),
  ];
}

/**
 * Bring an agent's live credentials whose fence core derives in line with it, as
 * {@link regrantLiveTokens} brings their grants (ISS-2361): its box credential on each box and the
 * credential its org gave it (`agent:`), each to the fence `fenceOf` answers for it (the box's for a
 * box credential, null for the agent's own). Every other token of the agent (a checkout's, a turn's)
 * keeps the fence it was minted with, and a person's tokens are never touched. Each move is kept in
 * `token_fence_changes`, by core (no user). Answers how many tokens moved.
 */
export async function refenceLiveTokens(
  tx: Tx,
  userId: string,
  fenceOf: (deviceId: string | null) => Promise<StoredFence>,
): Promise<number> {
  const live = await tx
    .select({
      id: personalAccessTokens.id,
      name: personalAccessTokens.name,
      deviceId: personalAccessTokens.deviceId,
      boundProjectId: personalAccessTokens.boundProjectId,
      projectIds: personalAccessTokens.projectIds,
    })
    .from(personalAccessTokens)
    .innerJoin(users, eq(users.id, personalAccessTokens.userId))
    .where(and(eq(personalAccessTokens.userId, userId), eq(users.kind, 'agent'), patIsLive()))
    .for('update', { of: personalAccessTokens });
  let moved = 0;
  for (const token of live) {
    const box = isDeviceTokenOf(token.name, token.deviceId);
    if (!box && !token.name.startsWith(AGENT_TOKEN_NAME_PREFIX)) continue;
    const want = await fenceOf(box ? token.deviceId : null);
    const was = tokenFence(token);
    const next = tokenFence(want);
    if (sameReach(was, next)) continue;
    await tx
      .update(personalAccessTokens)
      .set({ boundProjectId: want.boundProjectId, projectIds: want.projectIds })
      .where(eq(personalAccessTokens.id, token.id));
    await tx.insert(tokenFenceChanges).values({
      tokenId: token.id,
      userId: null,
      beforeProjects: was ? [...was] : null,
      afterProjects: [...(next ?? [])],
    });
    moved += 1;
  }
  return moved;
}

export interface VerifiedPat {
  row: Pat;
  ownerKind: UserKind;
}

// iterates ALL candidate rows even after the first match so latency does not depend on the matching row's position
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
    // as many verifications as a wrong token under a known prefix costs, so latency does not say whether the prefix exists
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

export async function countUnprovenPatPeppers(): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(personalAccessTokens)
    .where(and(eq(personalAccessTokens.pepperProven, false), patIsLive()));
  return row?.n ?? 0;
}

export async function logUnprovenPatPeppers(): Promise<void> {
  const unproven = await countUnprovenPatPeppers();
  if (unproven > 0) {
    logger.warn(
      { unproven },
      'pat: live tokens not yet proven under PAT_PEPPER; each verifies under the legacy pepper until its next use rehashes it (amnesty: .forge/conformance.json $amnesties pat-legacy-pepper)',
    );
  }
}

// errors are swallowed: never block the request path on this write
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

/** Every token whose stored prefix starts with `prefix`, live or revoked; the caller bounds whose it may see. */
export async function patsByPrefix(prefix: string): Promise<Pat[]> {
  return db
    .select()
    .from(personalAccessTokens)
    .where(sql`starts_with(${personalAccessTokens.tokenPrefix}, ${prefix})`)
    .orderBy(personalAccessTokens.createdAt);
}

// idempotent; null when no (id, userId) matched, so the caller surfaces 404 without an existence leak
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

// an expired token, never revoked, holds no seat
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

export async function listPatsOf(userId: string) {
  return db
    .select()
    .from(personalAccessTokens)
    .where(eq(personalAccessTokens.userId, userId))
    .orderBy(desc(personalAccessTokens.createdAt));
}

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

export async function lastFreshAuthAt(userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: users.lastFreshAuthAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.at ?? null;
}
