import type { ActorAgency } from '@forge/contracts/permissions';
import type {
  TeachingEntry,
  TeachingInForce,
  TeachingScope,
  TeachingSnapshotRead,
  TeachingSnapshotView,
  TeachingText,
  TeachingWrite,
} from '@forge/contracts/teaching';
import { TIER_POLICY_SLUG } from '@forge/contracts/tiers';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects, teachingSnapshots } from '../db/schema.js';
import { doorCatalog, doorNames } from '../lib/door-catalog.js';
import { userNames } from '../lib/people.js';
import { RefusalError } from '../lib/refusal.js';
import { tierPolicyPort } from './ports.js';
import {
  effectiveTeaching,
  lockedBelow,
  refuse,
  type TeachingLayer,
  type TeachingSet,
  validateTeaching,
} from './teaching-rules.js';
import { REQUIRED_TEACHING } from './teaching-slugs.js';

export interface Tier {
  orgId: string | null;
  projectId: string | null;
}

export interface TeachingWriter {
  userId: string | null;
  agency: ActorAgency;
}

type Row = typeof teachingSnapshots.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const CACHE_MS = 10_000;
const scopeOf = (t: Tier): TeachingScope =>
  t.projectId ? 'project' : t.orgId ? 'org' : 'platform';

const tierWhere = (t: Tier) =>
  and(
    t.orgId ? eq(teachingSnapshots.orgId, t.orgId) : isNull(teachingSnapshots.orgId),
    t.projectId
      ? eq(teachingSnapshots.projectId, t.projectId)
      : isNull(teachingSnapshots.projectId),
  );

const setOf = (row: Row | undefined): TeachingSet =>
  new Map(Object.entries((row?.entries ?? {}) as Record<string, TeachingEntry>));

const asJson = (set: TeachingSet): Record<string, TeachingEntry> => Object.fromEntries(set);

function doorExists(id: string): boolean {
  const catalog = doorCatalog();
  const names = doorNames(catalog.doors);
  return catalog.doors.some(
    (d) => d.id === id || d.twins?.includes(id) || d.card?.id === id || names.get(d.id) === id,
  );
}

const checks = { required: REQUIRED_TEACHING, doorExists };

type Names = ReadonlyMap<string, string>;

const namesOf = (rows: readonly Row[]): Promise<Names> =>
  userNames(rows.flatMap((r) => [r.createdBy, r.activatedBy, r.endedBy]));

const nameIn = (names: Names, id: string | null): string | null =>
  id === null ? null : (names.get(id) ?? null);

const viewOf = (r: Row, names: Names): TeachingSnapshotView => ({
  id: r.id,
  scope: scopeOf({ orgId: r.orgId, projectId: r.projectId }),
  orgId: r.orgId,
  projectId: r.projectId,
  state: r.state,
  previousId: r.previousId,
  baseId: r.baseId,
  slugs: [...setOf(r)].map(([slug, e]) => ({
    slug,
    version: e.version,
    bytes: Buffer.byteLength(e.body, 'utf8'),
  })),
  reason: r.reason,
  createdBy: r.createdBy,
  createdByName: nameIn(names, r.createdBy),
  createdAt: r.createdAt.toISOString(),
  activatedAt: r.activatedAt?.toISOString() ?? null,
  activatedBy: r.activatedBy,
  activatedByName: nameIn(names, r.activatedBy),
  endedBy: r.endedBy,
  endedByName: nameIn(names, r.endedBy),
  endedReason: r.endedReason,
});

const oneView = async (r: Row): Promise<TeachingSnapshotView> => viewOf(r, await namesOf([r]));

async function activeRow(
  t: Tier,
  reader: Pick<typeof db, 'select'> = db,
): Promise<Row | undefined> {
  const [row] = await reader
    .select()
    .from(teachingSnapshots)
    .where(and(tierWhere(t), eq(teachingSnapshots.state, 'active')))
    .limit(1);
  return row;
}

const tiersIn = (orgId: string, projectId: string): Tier[] => [
  { orgId: null, projectId: null },
  { orgId, projectId: null },
  { orgId, projectId },
];

export async function tiersOf(projectId: string): Promise<Tier[]> {
  const [project] = await db
    .select({ orgId: projects.orgId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw refuse('TEACHING_SNAPSHOT_UNKNOWN', `project ${projectId} is unknown`);
  return tiersIn(project.orgId, projectId);
}

async function layersOf(tiers: readonly Tier[]): Promise<TeachingLayer[]> {
  const rows = await Promise.all(tiers.map((t) => activeRow(t)));
  return tiers.map((t, i) => ({ scope: scopeOf(t), entries: setOf(rows[i]) }));
}

const cache = new Map<string, { at: number; layers: TeachingLayer[]; ids: string[] }>();

export function forgetTeaching(): void {
  cache.clear();
}

export type ActiveSet = { id: string; entries: TeachingSet } | undefined;

const activeSetOf = async (t: Tier): Promise<ActiveSet> => {
  const row = await activeRow(t);
  return row && { id: row.id, entries: setOf(row) };
};

let readActive: (t: Tier) => Promise<ActiveSet> = activeSetOf;
let readTiers: (projectId: string) => Promise<Tier[]> = tiersOf;

export function provideTeachingReader(reader: ((t: Tier) => Promise<ActiveSet>) | null): void {
  readActive = reader ?? activeSetOf;
  readTiers = reader ? async (id) => tiersIn(id, id) : tiersOf;
  cache.clear();
}

async function cachedLayers(tiers: readonly Tier[]) {
  const key = tiers.map((t) => `${t.orgId ?? ''}/${t.projectId ?? ''}`).join('|');
  const held = cache.get(key);
  if (held && Date.now() - held.at < CACHE_MS) return held;
  const sets = await Promise.all(tiers.map((t) => readActive(t)));
  const fresh = {
    at: Date.now(),
    layers: tiers.map(
      (t, i): TeachingLayer => ({ scope: scopeOf(t), entries: sets[i]?.entries ?? new Map() }),
    ),
    ids: sets.map((r) => r?.id ?? ''),
  };
  cache.set(key, fresh);
  return fresh;
}

export async function resolveTeaching(tiers: readonly Tier[], slug: string): Promise<TeachingText> {
  const { layers, ids } = await cachedLayers(tiers);
  const entry = effectiveTeaching(layers).get(slug);
  if (!entry) {
    throw refuse(
      'TEACHING_TEXT_MISSING',
      `no tier holds a text under \`${slug}\`: it is taught in knowledge and never answered from a default in core, so write it (PUT .../teaching/${slug}) and activate it`,
      '/slug',
    );
  }
  const at = layers.findIndex((l) => l.scope === entry.from);
  return { ...entry, from: entry.from, snapshotId: ids[at] ?? '' };
}

export const PLATFORM_TIER: Tier = { orgId: null, projectId: null };

export async function taughtText(slug: string, projectId?: string): Promise<TeachingText> {
  return resolveTeaching(projectId ? await readTiers(projectId) : [PLATFORM_TIER], slug);
}

export async function effectiveTeachingOf(tiers: readonly Tier[]): Promise<TeachingInForce[]> {
  const { layers } = await cachedLayers(tiers);
  return [...effectiveTeaching(layers)].map(([slug, e]) => ({
    slug,
    title: e.title,
    version: e.version,
    from: e.from,
    bytes: Buffer.byteLength(e.body, 'utf8'),
    locked: e.locked,
  }));
}

const tierPolicyIn = (layers: readonly TeachingLayer[]) =>
  effectiveTeaching(layers).get(TIER_POLICY_SLUG) ?? null;

const TIER_ADMIN = {
  platform: { permission: 'instance admin', at: '/api/admin' },
  org: { permission: 'org.admin', at: '/api/orgs/' },
  project: { permission: 'project.admin', at: '/api/projects/' },
} as const;

async function requireNoLoosening(
  by: TeachingWriter,
  tier: Tier,
  below: readonly TeachingLayer[],
  was: TeachingSet,
  now: TeachingSet,
  act: string,
): Promise<void> {
  if (by.agency !== 'agent') return;
  const scope = scopeOf(tier);
  const { permission, at } = TIER_ADMIN[scope];
  const refusals = await tierPolicyPort('tierPolicyLoosenings')({
    projectId: tier.projectId,
    permission,
    was: tierPolicyIn([...below, { scope, entries: was }]),
    now: tierPolicyIn([...below, { scope, entries: now }]),
    way: `${act.replace('{at}', `${at}${tier.projectId ?? tier.orgId ?? ''}`)}. The active policy stays`,
  });
  if (refusals.length > 0) throw new RefusalError(refusals, 'TIER_LOOSENING_NEEDS_PERSON');
}

export async function writeTeaching(
  tiers: readonly Tier[],
  slug: string,
  write: TeachingWrite,
  userId: string | null,
): Promise<TeachingSnapshotView> {
  const tier = tiers[tiers.length - 1] as Tier;
  const below = await layersOf(tiers.slice(0, -1));
  const lock = lockedBelow(below, slug);
  if (lock) {
    throw refuse(
      'TEACHING_LOCKED',
      `\`${slug}\` is locked by the ${lock.scope} tier: a higher tier may not override it. Ask for the lock to be lifted there; nothing was written`,
      '/slug',
    );
  }
  const base = await activeRow(tier);
  const held = setOf(base);
  const next = new Map(held);
  const summary =
    write.summary ?? held.get(slug)?.summary ?? effectiveTeaching(below).get(slug)?.summary;
  next.set(slug, {
    slug,
    title: write.title,
    ...(summary === undefined ? {} : { summary }),
    body: write.body,
    doors: write.doors,
    locked: write.locked,
    version: (held.get(slug)?.version ?? 0) + 1,
  });
  validateTeaching([...below, { scope: scopeOf(tier), entries: next }], checks);
  if (slug === TIER_POLICY_SLUG && tier.projectId) {
    const unknown = await tierPolicyPort('tierPolicyUnknown')(
      tier.projectId,
      held.get(slug) ?? null,
      next.get(slug) ?? null,
    );
    if (unknown.length > 0) throw new RefusalError(unknown, 'TEACHING_REFUSED');
  }
  const [row] = await db
    .insert(teachingSnapshots)
    .values({
      orgId: tier.orgId,
      projectId: tier.projectId,
      state: 'candidate',
      entries: asJson(next),
      baseId: base?.id ?? null,
      reason: write.reason,
      createdBy: userId,
    })
    .returning();
  if (!row) throw new Error('teaching: the insert returned no row');
  return oneView(row);
}

async function flip(
  tx: Tx,
  id: string,
  set: Partial<typeof teachingSnapshots.$inferInsert>,
): Promise<void> {
  await tx.update(teachingSnapshots).set(set).where(eq(teachingSnapshots.id, id));
}

async function lockTier(tx: Tx, t: Tier): Promise<void> {
  const key = `teaching:${t.orgId ?? ''}:${t.projectId ?? ''}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
}

export async function activateTeaching(
  tiers: readonly Tier[],
  snapshotId: string,
  by: TeachingWriter,
): Promise<TeachingSnapshotView> {
  const tier = tiers[tiers.length - 1] as Tier;
  const below = await layersOf(tiers.slice(0, -1));
  const activated = await db.transaction(async (tx) => {
    await lockTier(tx, tier);
    const [candidate] = await tx
      .select()
      .from(teachingSnapshots)
      .where(and(eq(teachingSnapshots.id, snapshotId), tierWhere(tier)))
      .limit(1);
    if (!candidate) {
      throw refuse(
        'TEACHING_SNAPSHOT_UNKNOWN',
        `this tier holds no snapshot ${snapshotId}: GET .../teaching lists the ones it holds. The active set stays`,
        '/snapshotId',
      );
    }
    if (candidate.state !== 'candidate') {
      throw refuse(
        'TEACHING_CANDIDATE_STALE',
        `snapshot ${snapshotId} is ${candidate.state}, not a candidate: write the text again to build a new one. The active set stays`,
        '/snapshotId',
      );
    }
    const current = await activeRow(tier, tx);
    if ((current?.id ?? null) !== candidate.baseId) {
      throw refuse(
        'TEACHING_CANDIDATE_STALE',
        `snapshot ${snapshotId} was built on a set that is no longer active, and activating it would drop what replaced that set: write the text again on the active one. The active set stays`,
        '/snapshotId',
      );
    }
    validateTeaching([...below, { scope: scopeOf(tier), entries: setOf(candidate) }], checks);
    await requireNoLoosening(
      by,
      tier,
      below,
      setOf(current),
      setOf(candidate),
      `Snapshot ${candidate.id} stays a candidate, the proposal they decide: POST {at}/teaching-snapshots/${candidate.id}/activate`,
    );
    const now = new Date();
    if (current) await flip(tx, current.id, { state: 'superseded' });
    const activeNow = {
      state: 'active' as const,
      previousId: current?.id ?? null,
      activatedAt: now,
      activatedBy: by.userId,
    };
    await flip(tx, candidate.id, activeNow);
    return { ...candidate, ...activeNow };
  });
  forgetTeaching();
  return oneView(activated);
}

export async function rollbackTeaching(
  tiers: readonly Tier[],
  by: TeachingWriter,
  reason: string,
): Promise<TeachingSnapshotView> {
  const tier = tiers[tiers.length - 1] as Tier;
  const below = await layersOf(tiers.slice(0, -1));
  const restored = await db.transaction(async (tx) => {
    await lockTier(tx, tier);
    const current = await activeRow(tier, tx);
    const [previous] = current?.previousId
      ? await tx
          .select()
          .from(teachingSnapshots)
          .where(eq(teachingSnapshots.id, current.previousId))
          .limit(1)
      : [];
    if (!current || (!previous && !tier.orgId)) {
      throw refuse(
        'TEACHING_NO_PREVIOUS',
        `this tier has no earlier set to return to: ${current ? 'the active one was the first, and core reads its texts' : 'nothing is active'}. Nothing changed`,
      );
    }
    await requireNoLoosening(
      by,
      tier,
      below,
      setOf(current),
      setOf(previous),
      'They make the rollback: POST {at}/teaching-snapshots/rollback',
    );
    const ended = { state: 'rolled_back' as const, endedBy: by.userId, endedReason: reason };
    await flip(tx, current.id, ended);
    // a project's or an org's first set returns to the texts of the tiers below it
    if (!previous) return { ...current, ...ended };
    const activeNow = { state: 'active' as const, activatedAt: new Date(), activatedBy: by.userId };
    await flip(tx, previous.id, activeNow);
    return { ...previous, ...activeNow };
  });
  forgetTeaching();
  return oneView(restored);
}

/** One snapshot of this tier with every text it holds: read before a rollback, or beside its base. */
export async function readTeachingSnapshot(
  tier: Tier,
  snapshotId: string,
): Promise<TeachingSnapshotRead> {
  const [row] = await db
    .select()
    .from(teachingSnapshots)
    .where(and(eq(teachingSnapshots.id, snapshotId), tierWhere(tier)))
    .limit(1);
  if (!row) {
    throw refuse(
      'TEACHING_SNAPSHOT_UNKNOWN',
      `this tier holds no snapshot ${snapshotId}: GET .../teaching lists the ones it holds`,
      '/snapshotId',
    );
  }
  return { ...(await oneView(row)), entries: [...setOf(row).values()] };
}

/**
 * One text in force for a project, read from the active sets now: what core decides an agent's act
 * by may not be ten seconds old, so this read takes no cache. Null where no tier holds one.
 */
export async function textInForce(projectId: string, slug: string): Promise<TeachingText | null> {
  const tiers = await tiersOf(projectId);
  const rows = await Promise.all(tiers.map((t) => activeRow(t)));
  const layers = tiers.map(
    (t, i): TeachingLayer => ({ scope: scopeOf(t), entries: setOf(rows[i]) }),
  );
  const entry = effectiveTeaching(layers).get(slug);
  if (!entry) return null;
  return { ...entry, snapshotId: rows[layers.findIndex((l) => l.scope === entry.from)]?.id ?? '' };
}

export async function teachingHistory(tier: Tier, limit = 20): Promise<TeachingSnapshotView[]> {
  const rows = await db
    .select()
    .from(teachingSnapshots)
    .where(tierWhere(tier))
    .orderBy(desc(teachingSnapshots.createdAt))
    .limit(limit);
  const names = await namesOf(rows);
  return rows.map((r) => viewOf(r, names));
}
