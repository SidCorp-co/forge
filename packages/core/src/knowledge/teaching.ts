import type {
  TeachingEntry,
  TeachingScope,
  TeachingSnapshotView,
  TeachingText,
  TeachingWrite,
} from '@forge/contracts/teaching';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects, teachingSnapshots } from '../db/schema.js';
import { doorCatalog, doorNames } from '../lib/door-catalog.js';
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

export const viewOf = (r: Row): TeachingSnapshotView => ({
  id: r.id,
  scope: scopeOf({ orgId: r.orgId, projectId: r.projectId }),
  orgId: r.orgId,
  projectId: r.projectId,
  state: r.state,
  previousId: r.previousId,
  slugs: [...setOf(r)].map(([slug, e]) => ({
    slug,
    version: e.version,
    bytes: Buffer.byteLength(e.body, 'utf8'),
  })),
  reason: r.reason,
  createdBy: r.createdBy,
  createdAt: r.createdAt.toISOString(),
  activatedAt: r.activatedAt?.toISOString() ?? null,
  activatedBy: r.activatedBy,
  endedBy: r.endedBy,
  endedReason: r.endedReason,
});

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

export async function tiersOf(projectId: string): Promise<Tier[]> {
  const [project] = await db
    .select({ orgId: projects.orgId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw refuse('TEACHING_SNAPSHOT_UNKNOWN', `project ${projectId} is unknown`);
  return [
    { orgId: null, projectId: null },
    { orgId: project.orgId, projectId: null },
    { orgId: project.orgId, projectId },
  ];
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

export function provideTeachingReader(reader: ((t: Tier) => Promise<ActiveSet>) | null): void {
  readActive = reader ?? activeSetOf;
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
  return resolveTeaching(projectId ? await tiersOf(projectId) : [PLATFORM_TIER], slug);
}

export async function effectiveTeachingOf(
  tiers: readonly Tier[],
): Promise<
  { slug: string; version: number; from: TeachingScope; bytes: number; locked: boolean }[]
> {
  const { layers } = await cachedLayers(tiers);
  return [...effectiveTeaching(layers)].map(([slug, e]) => ({
    slug,
    version: e.version,
    from: e.from,
    bytes: Buffer.byteLength(e.body, 'utf8'),
    locked: e.locked,
  }));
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
  next.set(slug, {
    slug,
    title: write.title,
    body: write.body,
    doors: write.doors,
    locked: write.locked,
    version: (held.get(slug)?.version ?? 0) + 1,
  });
  validateTeaching([...below, { scope: scopeOf(tier), entries: next }], checks);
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
  return viewOf(row);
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
  userId: string | null,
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
    const now = new Date();
    if (current) await flip(tx, current.id, { state: 'superseded' });
    const activeNow = {
      state: 'active' as const,
      previousId: current?.id ?? null,
      activatedAt: now,
      activatedBy: userId,
    };
    await flip(tx, candidate.id, activeNow);
    return { ...candidate, ...activeNow };
  });
  forgetTeaching();
  return viewOf(activated);
}

export async function rollbackTeaching(
  tiers: readonly Tier[],
  userId: string | null,
  reason: string,
): Promise<TeachingSnapshotView> {
  const tier = tiers[tiers.length - 1] as Tier;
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
    if (!current || !previous) {
      throw refuse(
        'TEACHING_NO_PREVIOUS',
        `this tier has no earlier set to return to: ${current ? 'the active one was the first' : 'nothing is active'}. Nothing changed`,
      );
    }
    await flip(tx, current.id, { state: 'rolled_back', endedBy: userId, endedReason: reason });
    const activeNow = { state: 'active' as const, activatedAt: new Date(), activatedBy: userId };
    await flip(tx, previous.id, activeNow);
    return { ...previous, ...activeNow };
  });
  forgetTeaching();
  return viewOf(restored);
}

export async function teachingHistory(tier: Tier, limit = 20): Promise<TeachingSnapshotView[]> {
  const rows = await db
    .select()
    .from(teachingSnapshots)
    .where(tierWhere(tier))
    .orderBy(desc(teachingSnapshots.createdAt))
    .limit(limit);
  return rows.map(viewOf);
}
