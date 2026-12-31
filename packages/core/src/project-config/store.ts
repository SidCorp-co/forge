import { parseSecretRef, secretRefOf } from '@forge/contracts/project-config';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import type { BindingRole } from '../db/release-axes.js';
import { integrationBindings, projects, runners } from '../db/schema.js';
import { projectConfigChanges } from '../db/schema-config-changes.js';
import {
  projectConfigDocuments,
  projectPolicies,
  projectSecrets,
  projectTestingProfiles,
} from '../db/schema-project-config.js';
import { lockXact } from '../lib/advisory-lock.js';
import { isUniqueViolation, uniqueViolationConstraint } from '../lib/db-errors.js';
import { DEFAULT_POLICY } from './default-policy.js';
import type { ApiRefusal } from './documents.js';
import { projectConfigPorts } from './ports.js';
import type { ProjectDocument } from './schema.js';

export interface StoredDocument {
  revision: number;
  document: unknown;
  /** Null only on a project document revision Forge wrote itself (REQ-76 BC-13). */
  updatedBy: string | null;
  updatedAt: Date;
}

interface StoredProfile extends StoredDocument {
  profileId: string;
}

interface BindingRow {
  id: string;
  role: BindingRole;
  provider: string;
  label: string;
  config?: unknown;
}

export interface SecretName {
  scope: string;
  name: string;
  updatedAt: Date;
}

interface DeviceCheckout {
  deviceId: string;
  repoPath: string | null;
  branch: string | null;
}

export type CasResult =
  | { ok: true; stored: StoredDocument; created: boolean }
  | { ok: false; storedRevision: number | null }
  | { ok: false; refusal: ApiRefusal };

interface CasInput {
  projectId: string;
  baseRevision: number | null;
  document: unknown;
  userId: string;
}

/** A project document write: null `userId` is Forge itself; `also` runs in the write's transaction once it changed the row. */
interface ProjectCasInput extends Omit<CasInput, 'userId'> {
  userId: string | null;
  also?: (tx: Tx, stored: StoredDocument) => Promise<void>;
}

/** One row for the revision a reasoned write made, in that write's own transaction (ISS-1487). */
export async function recordConfigChange(
  tx: Tx,
  input: {
    projectId: string;
    userId: string | null;
    stored: StoredDocument;
    change: { reason: string; paths: readonly string[] };
  },
): Promise<void> {
  await tx.insert(projectConfigChanges).values({
    projectId: input.projectId,
    configRevision: input.stored.revision,
    actorUserId: input.userId,
    paths: [...input.change.paths],
    reason: input.change.reason,
  });
}

/** The reasoned changes of a project's document, newest first. */
export async function readConfigChangeRows(projectId: string, limit: number) {
  return db
    .select()
    .from(projectConfigChanges)
    .where(eq(projectConfigChanges.projectId, projectId))
    .orderBy(desc(projectConfigChanges.createdAt))
    .limit(limit);
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const lockConfig = (tx: Tx, kind: string, projectId: string, extra = '') =>
  lockXact(tx, 'projectConfig', `${kind}:${projectId}:${extra}`);

export const drizzleConfigStore = {
  async workflowTemplatesInUse(projectId: string): Promise<Map<string, string[]>> {
    const rows = (await db.execute(sql`
      SELECT flow, document->'template'->>'id' AS id, document->'template'->>'version' AS version
      FROM project_workflows
      WHERE project_id = ${projectId} AND document->>'version' = '2' AND document ? 'template'
    `)) as unknown as Array<{ flow: string; id: string; version: string }>;
    const out = new Map<string, string[]>();
    for (const r of rows) {
      const key = `${r.id}@${r.version}`;
      out.set(key, [...(out.get(key) ?? []), r.flow]);
    }
    return out;
  },

  /** The project documents of `projectIds`, each with its project, for a read across projects. */
  async readProjects(
    projectIds: readonly string[],
  ): Promise<(StoredDocument & { projectId: string })[]> {
    return db
      .select()
      .from(projectConfigDocuments)
      .where(inArray(projectConfigDocuments.projectId, [...projectIds]));
  },

  async readProject(projectId: string): Promise<StoredDocument | null> {
    const [row] = await db
      .select()
      .from(projectConfigDocuments)
      .where(eq(projectConfigDocuments.projectId, projectId))
      .limit(1);
    return row ?? null;
  },

  // the document is the slug's and the name's one source; `projects.slug` and `projects.name` are its projection, written in the document's transaction so a lookup by slug, a listing by name and the document never disagree
  async casProject({
    projectId,
    baseRevision,
    document,
    userId,
    also,
  }: ProjectCasInput): Promise<CasResult> {
    const { slug, name } = (document as ProjectDocument).project;
    try {
      return await db.transaction(async (tx) => {
        await lockConfig(tx, 'project', projectId);
        const [current] = await tx
          .select()
          .from(projectConfigDocuments)
          .where(eq(projectConfigDocuments.projectId, projectId))
          .limit(1);
        const storedRevision = current?.revision ?? null;
        if (storedRevision !== baseRevision) return { ok: false as const, storedRevision };
        if (current && sameJson(current.document, document)) {
          return { ok: true as const, stored: current, created: false };
        }
        const revision = (storedRevision ?? 0) + 1;
        const now = new Date();
        const [row] = await tx
          .insert(projectConfigDocuments)
          .values({ projectId, revision, document, updatedBy: userId, updatedAt: now })
          .onConflictDoUpdate({
            target: projectConfigDocuments.projectId,
            set: { revision, document, updatedBy: userId, updatedAt: now },
          })
          .returning();
        if (!row) throw new Error('project-config: document upsert returned no row');
        if (!(await projectConfigPorts().projectDocumentNames(tx, projectId, { slug, name }))) {
          throw new Error(
            `project-config: project ${projectId} has a document and no projects row`,
          );
        }
        await also?.(tx, row);
        return { ok: true as const, stored: row, created: true };
      });
    } catch (err) {
      if (isUniqueViolation(err) && uniqueViolationConstraint(err) === 'projects_slug_unique') {
        return {
          ok: false,
          refusal: {
            code: 'SLUG_TAKEN',
            path: '/project/slug',
            detail: `slug "${slug}" is already another project's; a slug is unique across the deployment.`,
          },
        };
      }
      throw err;
    }
  },

  /** The policies of `projectIds`, each with its project, for a read across projects. */
  async readPolicies(
    projectIds: readonly string[],
  ): Promise<(StoredDocument & { projectId: string })[]> {
    return db
      .select()
      .from(projectPolicies)
      .where(inArray(projectPolicies.projectId, [...projectIds]));
  },

  async readPolicy(projectId: string): Promise<StoredDocument | null> {
    const [row] = await db
      .select()
      .from(projectPolicies)
      .where(eq(projectPolicies.projectId, projectId))
      .limit(1);
    return row ?? null;
  },

  async casPolicy({ projectId, baseRevision, document, userId }: CasInput): Promise<CasResult> {
    return db.transaction(async (tx) => {
      await lockConfig(tx, 'policy', projectId);
      const [current] = await tx
        .select()
        .from(projectPolicies)
        .where(eq(projectPolicies.projectId, projectId))
        .limit(1);
      const storedRevision = current?.revision ?? null;
      if (storedRevision !== baseRevision) return { ok: false, storedRevision };
      if (current && sameJson(current.document, document)) {
        return { ok: true, stored: current, created: false };
      }
      const revision = (storedRevision ?? 0) + 1;
      const now = new Date();
      const [row] = await tx
        .insert(projectPolicies)
        .values({ projectId, revision, document, updatedBy: userId, updatedAt: now })
        .onConflictDoUpdate({
          target: projectPolicies.projectId,
          set: { revision, document, updatedBy: userId, updatedAt: now },
        })
        .returning();
      if (!row) throw new Error('project-config: policy upsert returned no row');
      return { ok: true, stored: row, created: true };
    });
  },

  async listTestingProfiles(projectId: string): Promise<StoredProfile[]> {
    return db
      .select()
      .from(projectTestingProfiles)
      .where(eq(projectTestingProfiles.projectId, projectId))
      .orderBy(projectTestingProfiles.profileId);
  },

  async readTestingProfile(projectId: string, profileId: string): Promise<StoredDocument | null> {
    const [row] = await db
      .select()
      .from(projectTestingProfiles)
      .where(
        and(
          eq(projectTestingProfiles.projectId, projectId),
          eq(projectTestingProfiles.profileId, profileId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async casTestingProfile({
    projectId,
    profileId,
    baseRevision,
    document,
    userId,
  }: CasInput & { profileId: string }): Promise<CasResult> {
    return db.transaction(async (tx) => {
      await lockConfig(tx, 'testing-profile', projectId, profileId);
      const where = and(
        eq(projectTestingProfiles.projectId, projectId),
        eq(projectTestingProfiles.profileId, profileId),
      );
      const [current] = await tx.select().from(projectTestingProfiles).where(where).limit(1);
      const storedRevision = current?.revision ?? null;
      if (storedRevision !== baseRevision) return { ok: false, storedRevision };
      if (current && sameJson(current.document, document)) {
        return { ok: true, stored: current, created: false };
      }
      const revision = (storedRevision ?? 0) + 1;
      const now = new Date();
      const [row] = await tx
        .insert(projectTestingProfiles)
        .values({ projectId, profileId, revision, document, updatedBy: userId, updatedAt: now })
        .onConflictDoUpdate({
          target: [projectTestingProfiles.projectId, projectTestingProfiles.profileId],
          set: { revision, document, updatedBy: userId, updatedAt: now },
        })
        .returning();
      if (!row) throw new Error('project-config: testing profile upsert returned no row');
      return { ok: true, stored: row, created: true };
    });
  },

  async deleteTestingProfile(projectId: string, profileId: string): Promise<boolean> {
    const rows = await db
      .delete(projectTestingProfiles)
      .where(
        and(
          eq(projectTestingProfiles.projectId, projectId),
          eq(projectTestingProfiles.profileId, profileId),
        ),
      )
      .returning({ profileId: projectTestingProfiles.profileId });
    return rows.length > 0;
  },

  async listActiveBindings(projectId: string): Promise<BindingRow[]> {
    return db
      .select({
        id: integrationBindings.id,
        role: integrationBindings.role,
        provider: integrationBindings.provider,
        label: integrationBindings.label,
        config: integrationBindings.config,
      })
      .from(integrationBindings)
      .where(
        and(eq(integrationBindings.projectId, projectId), eq(integrationBindings.active, true)),
      );
  },

  async slugTakenBy(projectId: string, slug: string): Promise<string | null> {
    const [holder] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.slug, slug), ne(projects.id, projectId)))
      .limit(1);
    return holder?.id ?? null;
  },

  async listSecretNames(projectId: string): Promise<SecretName[]> {
    return db
      .select({
        scope: projectSecrets.scope,
        name: projectSecrets.name,
        updatedAt: projectSecrets.updatedAt,
      })
      .from(projectSecrets)
      .where(eq(projectSecrets.projectId, projectId))
      .orderBy(projectSecrets.scope, projectSecrets.name);
  },

  async secretValues(projectId: string, refs: readonly string[]): Promise<Map<string, Buffer>> {
    const wanted = refs.map(parseSecretRef).filter((r) => r !== null);
    if (wanted.length === 0) return new Map();
    const rows = await db
      .select({
        scope: projectSecrets.scope,
        name: projectSecrets.name,
        valueEnc: projectSecrets.valueEnc,
      })
      .from(projectSecrets)
      .where(
        and(
          eq(projectSecrets.projectId, projectId),
          inArray(
            projectSecrets.scope,
            wanted.map((w) => w.scope),
          ),
        ),
      );
    return new Map(rows.map((r) => [secretRefOf(r.scope, r.name), r.valueEnc]));
  },

  /** Store one secret's value, inside `exec`; `created` says whether the project held none before. */
  async putSecret(
    exec: Tx,
    {
      projectId,
      scope,
      name,
      valueEnc,
    }: {
      projectId: string;
      scope: string;
      name: string;
      valueEnc: Buffer;
    },
  ): Promise<SecretName & { created: boolean }> {
    const now = new Date();
    const [row] = await exec
      .insert(projectSecrets)
      .values({ projectId, scope, name, valueEnc, updatedAt: now })
      .onConflictDoUpdate({
        target: [projectSecrets.projectId, projectSecrets.scope, projectSecrets.name],
        set: { valueEnc, updatedAt: now },
      })
      .returning({
        scope: projectSecrets.scope,
        name: projectSecrets.name,
        updatedAt: projectSecrets.updatedAt,
        // a row the upsert inserted is its transaction's own (xmax 0); one it updated is not
        created: sql<boolean>`(xmax = 0)`,
      });
    if (!row) throw new Error('project-config: secret upsert returned no row');
    return row;
  },

  /** Remove one secret; false when the project holds none by that scope and name. */
  async deleteSecret(exec: Tx, projectId: string, scope: string, name: string): Promise<boolean> {
    const rows = await exec
      .delete(projectSecrets)
      .where(
        and(
          eq(projectSecrets.projectId, projectId),
          eq(projectSecrets.scope, scope),
          eq(projectSecrets.name, name),
        ),
      )
      .returning({ name: projectSecrets.name });
    return rows.length > 0;
  },

  async deviceCheckout(projectId: string, deviceId: string): Promise<DeviceCheckout | null> {
    const [row] = await db
      .select({ deviceId: runners.deviceId, repoPath: runners.repoPath, branch: runners.branch })
      .from(runners)
      .where(
        and(
          eq(runners.projectId, projectId),
          eq(runners.deviceId, deviceId),
          eq(runners.type, 'claude-code'),
        ),
      )
      .limit(1);
    return row ?? null;
  },
};

/** A new project's first policy revision. */
/** A new project's policy, revision 1: the default, so no default is invented later. */
export async function seedProjectPolicy(tx: Tx, projectId: string, userId: string): Promise<void> {
  await tx
    .insert(projectPolicies)
    .values({ projectId, revision: 1, document: DEFAULT_POLICY, updatedBy: userId });
}
