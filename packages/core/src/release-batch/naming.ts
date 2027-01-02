// A release's name and summary (REQ-40 BC-14), written once it is drafted and kept through the cut:
// a draft's wait in `release_draft_namings` under its version, and the cut that takes the version
// carries them onto its run as `metadata.naming`, so a release is named in one place at a time. Every
// surface that names the release — its list row, its peek, its page and its exports — reads them
// here; nothing derives one.

import { type ReleaseNaming, ReleaseNamingSchema } from '@forge/contracts/release-notes';
import {
  and,
  asc,
  type Column,
  desc,
  eq,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
} from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { idOfParts, onePerId, partsOf } from '../db/read-memo.js';
import { pipelineRuns, releaseDraftNamings } from '../db/schema.js';
import { arrivedAfterOf } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { requireDeclaredOn } from '../permissions/index.js';
import { writeRunMetadata } from '../pipeline/index.js';
import { draftedVersion } from './draft-version.js';
import { RELEASE_GATE_STATUS } from './gate.js';
import { refuseRelease } from './refuse.js';

export interface StoredNaming extends ReleaseNaming {
  at: string;
  by: string | null;
}

/** The naming a run's metadata carries, or null where none was written: the one reader of it. */
export function readReleaseNaming(metadata: unknown): ReleaseNaming | null {
  const raw = (metadata as { naming?: unknown } | null)?.naming;
  const parsed = ReleaseNamingSchema.safeParse(
    raw && typeof raw === 'object'
      ? { name: (raw as StoredNaming).name, summary: (raw as StoredNaming).summary }
      : raw,
  );
  return parsed.success ? parsed.data : null;
}

function namingStamp(
  naming: ReleaseNaming,
  by: string | null,
  at?: Date,
): { naming: StoredNaming } {
  return { naming: { ...naming, at: (at ?? new Date()).toISOString(), by } };
}

/** The latest run cut as `version`, other than `except`: the attempt a re-cut of it follows. */
export async function runCutAs(
  projectId: string,
  version: string,
  executor: Tx = db,
  except?: string,
) {
  if (executor === db && !except) {
    // every project's asks before the quiet point are one read (ISS-1070 r6)
    return (await onePerId('runCutAs', idOfParts(projectId, version), runsCutAs)) ?? null;
  }
  const [run] = await executor
    .select({ id: pipelineRuns.id, metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(
      and(
        eq(pipelineRuns.projectId, projectId),
        eq(pipelineRuns.releaseVersion, version),
        except ? ne(pipelineRuns.id, except) : undefined,
      ),
    )
    .orderBy(desc(pipelineRuns.createdAt))
    .limit(1);
  return run ?? null;
}

/** The newest run cut as each project and version named (`idOfParts`). */
async function runsCutAs(keys: readonly string[]) {
  const rows = await db
    .selectDistinctOn([pipelineRuns.projectId, pipelineRuns.releaseVersion], {
      id: pipelineRuns.id,
      metadata: pipelineRuns.metadata,
      projectId: pipelineRuns.projectId,
      version: pipelineRuns.releaseVersion,
    })
    .from(pipelineRuns)
    .where(
      or(...keys.map((k) => versionOf(k, pipelineRuns.projectId, pipelineRuns.releaseVersion))),
    )
    .orderBy(pipelineRuns.projectId, pipelineRuns.releaseVersion, desc(pipelineRuns.createdAt));
  return new Map(
    rows.map(({ projectId, version, ...run }) => [idOfParts(projectId, version ?? ''), run]),
  );
}

const versionOf = (key: string, project: Column, version: Column) => {
  const [projectId = '', name = ''] = partsOf(key);
  return and(eq(project, projectId), eq(version, name));
};

async function pendingNaming(projectId: string, version: string, executor: Tx = db) {
  if (executor === db) {
    return (await onePerId('pendingNaming', idOfParts(projectId, version), pendingNamings)) ?? null;
  }
  const [row] = await executor
    .select()
    .from(releaseDraftNamings)
    .where(
      and(eq(releaseDraftNamings.projectId, projectId), eq(releaseDraftNamings.version, version)),
    )
    .limit(1);
  return row ?? null;
}

/** The naming written for each project and version named (`idOfParts`). */
async function pendingNamings(keys: readonly string[]) {
  const rows = await db
    .select()
    .from(releaseDraftNamings)
    .where(
      or(
        ...keys.map((k) =>
          versionOf(k, releaseDraftNamings.projectId, releaseDraftNamings.version),
        ),
      ),
    );
  const out = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const key = idOfParts(r.projectId, r.version);
    if (!out.has(key)) out.set(key, r);
  }
  return out;
}

/**
 * The name the draft cut as `version` carries: the one written while it was drafted, else the name of
 * the attempt it re-cuts, else null.
 */
export async function draftNaming(
  projectId: string,
  version: string,
): Promise<ReleaseNaming | null> {
  // both asked at once: the attempt is the draft's own refusal's ask too, so it costs no statement
  // and the naming waits on one wave, not two (ISS-1070 r17)
  const [pending, run] = await Promise.all([
    pendingNaming(projectId, version),
    runCutAs(projectId, version),
  ]);
  if (pending) return { name: pending.name, summary: pending.summary };
  return run ? readReleaseNaming(run.metadata) : null;
}

/**
 * Names the release drafted or cut as `version`, replacing what it was named before: the draft's
 * name waits for its cut, a cut release's is written onto its run. A version that is neither is
 * refused by name, saying which version is drafted.
 */
export async function nameRelease(
  projectId: string,
  version: string,
  naming: ReleaseNaming,
  /** Who named it; null for the assistant's draft (`release-page/naming-refresh.ts`). */
  by: string | null,
): Promise<{ version: string; state: 'draft' | 'cut'; runId: string | null } & ReleaseNaming> {
  const drafted = await draftedVersion(projectId);
  if (version === drafted) {
    // the roster it is named over: the name carries only to a cut of that roster (ISS-2276 c72)
    const { placeDraft } = await import('./release-read-draft.js');
    const roster = [...((await placeDraft(projectId))?.part.issueIds ?? [])].sort();
    await db
      .insert(releaseDraftNamings)
      .values({ projectId, version, ...naming, namedBy: by, roster })
      .onConflictDoUpdate({
        target: [releaseDraftNamings.projectId, releaseDraftNamings.version],
        set: { ...naming, namedBy: by, namedAt: new Date(), roster },
      });
    return { version, state: 'draft', runId: null, ...naming };
  }
  const run = await runCutAs(projectId, version);
  if (!run) {
    const draft = drafted
      ? `the release drafted is ${drafted}`
      : 'nothing waits at the release gate, so no release is drafted';
    throw refuseRelease(
      'RELEASE_VERSION_UNKNOWN',
      `${version} is neither drafted nor cut in this project (${draft}): name the drafted release by its version, or a release already cut.`,
      '/version',
    );
  }
  await writeRunMetadata(run.id, { merge: namingStamp(naming, by), touch: true });
  return { version, state: 'cut', runId: run.id, ...naming };
}

/**
 * The assistant's name for a release nobody named (REQ-40 BC-14): written only while the release
 * still has none, so a name a person or the master wrote meanwhile is never replaced by a draft.
 */
export async function nameUnnamedRelease(
  projectId: string,
  version: string,
  naming: ReleaseNaming,
): Promise<'named' | 'already_named'> {
  if ((await draftNaming(projectId, version)) !== null) return 'already_named';
  await nameRelease(projectId, version, naming, null);
  return 'named';
}

/** `nameRelease` as `userId`, who names a release only where they may cut one (project.admin). */
export async function nameReleaseAs(
  projectId: string,
  version: string,
  naming: ReleaseNaming,
  userId: string,
): ReturnType<typeof nameRelease> {
  await requireDeclaredOn(projectId, userId, 'project.admin');
  return nameRelease(projectId, version, naming, userId);
}

interface NamedCut {
  projectId: string;
  version: string;
  runId: string;
  roster: string[];
}

/**
 * `naming`, else null where every issue of the cut reached the gate after it was written. A name
 * describes what waited when it was written, so that one named a roster that left the gate uncut
 * (catalog-api 2026-10-23: release records shipped it under no version, and a cut a week on took it).
 */
async function namingOfRoster(
  tx: Tx,
  naming: StoredNaming,
  cut: NamedCut,
): Promise<StoredNaming | null> {
  const at = new Date(naming.at);
  if (Number.isNaN(at.getTime())) return naming;
  const arrived = await arrivedAfterOf(tx, cut.roster, RELEASE_GATE_STATUS, at);
  if (arrived.size < new Set(cut.roster).size) return naming;
  logger.info(
    { projectId: cut.projectId, runId: cut.runId, version: cut.version, name: naming.name },
    'release naming: named before any issue this cut carries reached the gate, so the cut does not carry it',
  );
  return null;
}

const sameRoster = (a: readonly string[], b: readonly string[]) => {
  const x = new Set(a.map((id) => id.toLowerCase()));
  const y = new Set(b.map((id) => id.toLowerCase()));
  return x.size === y.size && [...x].every((id) => y.has(id));
};

/** The name its draft was given for this roster, else that of the attempt it re-cuts, else null. */
async function inheritedNaming(
  tx: Tx,
  drafted: typeof releaseDraftNamings.$inferSelect | null,
  cut: NamedCut,
): Promise<StoredNaming | null> {
  if (drafted?.roster && !sameRoster(drafted.roster, cut.roster)) {
    // named over another roster (sid-growth 0.176.9: named over ISS-228, cut carrying ISS-213)
    logger.info(
      { projectId: cut.projectId, runId: cut.runId, version: cut.version, name: drafted.name },
      'release naming: named over another roster than the cut carries, so the cut does not carry it',
    );
    return null;
  }
  if (drafted) {
    const { name, summary, namedAt, namedBy } = drafted;
    const kept = await namingOfRoster(
      tx,
      { name, summary, at: namedAt.toISOString(), by: namedBy },
      cut,
    );
    if (kept) return kept;
  }
  const earlier = await runCutAs(cut.projectId, cut.version, tx, cut.runId);
  if (!earlier || readReleaseNaming(earlier.metadata) === null) return null;
  return namingOfRoster(tx, (earlier.metadata as { naming: StoredNaming }).naming, cut);
}

/**
 * Gives the run the cut just opened as `version` its name, inside the cut's transaction: the one the
 * cut was handed, else one written for the roster it carries — its draft's, then the attempt it
 * re-cuts. The draft's row goes either way, consumed, overridden or outlived.
 */
export async function carryNaming(
  tx: Tx,
  cut: NamedCut & { given: ReleaseNaming | null; by: string },
): Promise<void> {
  const drafted = await pendingNaming(cut.projectId, cut.version, tx);
  const naming = cut.given
    ? namingStamp(cut.given, cut.by).naming
    : await inheritedNaming(tx, drafted, cut);
  if (naming) await writeRunMetadata(cut.runId, { merge: { naming }, touch: false }, tx);
  if (drafted) await tx.delete(releaseDraftNamings).where(eq(releaseDraftNamings.id, drafted.id));
}

/**
 * The releases drafted, or cut and not yet out nor ended unshipped, that carry no name: each is the
 * project's to name (`PUT …/releases/:version/naming`, project.admin; the master is asked only where it
 * holds that, `masters/owed.ts`), oldest first and the draft last. A
 * shipped release is history.
 */
export async function unnamedReleases(projectId: string): Promise<{ version: string }[]> {
  const [rows, drafted] = await Promise.all([
    db
      .select({ version: pipelineRuns.releaseVersion, metadata: pipelineRuns.metadata })
      .from(pipelineRuns)
      .where(
        and(
          eq(pipelineRuns.projectId, projectId),
          isNotNull(pipelineRuns.releaseVersion),
          isNull(pipelineRuns.releaseReleasedAt),
          notInArray(pipelineRuns.status, ['cancelled', 'failed']),
        ),
      )
      .orderBy(asc(pipelineRuns.createdAt)),
    draftedVersion(projectId),
  ]);
  const cut = rows.flatMap((r) =>
    r.version && r.version !== drafted && readReleaseNaming(r.metadata) === null ? [r.version] : [],
  );
  const draft = drafted && (await draftNaming(projectId, drafted)) === null ? [drafted] : [];
  return [...new Set([...cut, ...draft])].map((version) => ({ version }));
}
