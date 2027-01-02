import { secretRefOf } from '@forge/contracts/project-config';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { orgSecretDeclarations, orgSecretEvents, orgSecrets } from '../db/schema-org-secrets.js';
import { projectSecrets } from '../db/schema-project-config.js';
import { lockXact } from '../lib/advisory-lock.js';
import { projectOrgOf } from '../lib/authz.js';

export type OrgSecretRow = typeof orgSecrets.$inferSelect;
export type OrgSecretEventRow = typeof orgSecretEvents.$inferSelect;

export interface DeclaredSharedSecret extends OrgSecretRow {
  declarationId: string;
  declaredAt: Date;
}

export async function lockSecretRef(tx: Tx, projectId: string, ref: string): Promise<void> {
  await lockXact(tx, 'secretRef', `${projectId}:${ref}`);
}

export async function holdsOwnSecret(
  tx: Tx,
  projectId: string,
  scope: string,
  name: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ name: projectSecrets.name })
    .from(projectSecrets)
    .where(
      and(
        eq(projectSecrets.projectId, projectId),
        eq(projectSecrets.scope, scope),
        eq(projectSecrets.name, name),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function declaredWhere(
  projectId: string,
  more: ReturnType<typeof and>,
  tx: Tx,
): Promise<DeclaredSharedSecret[]> {
  const orgId = await projectOrgOf(projectId, tx);
  if (orgId === null) return [];
  const rows = await tx
    .select({ declaration: orgSecretDeclarations, secret: orgSecrets })
    .from(orgSecretDeclarations)
    .innerJoin(orgSecrets, eq(orgSecrets.id, orgSecretDeclarations.orgSecretId))
    .where(and(eq(orgSecretDeclarations.projectId, projectId), eq(orgSecrets.orgId, orgId), more))
    .orderBy(orgSecrets.scope, orgSecrets.name);
  return rows.map((r) => ({
    ...r.secret,
    declarationId: r.declaration.id,
    declaredAt: r.declaration.declaredAt,
  }));
}

export async function projectsDeclaringSets(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ projectId: orgSecretDeclarations.projectId })
    .from(orgSecretDeclarations);
  return rows.map((r) => r.projectId);
}

export const declaredSharedSecrets = (projectId: string, tx: Tx = db) =>
  declaredWhere(projectId, undefined, tx);

export async function declaredSharedById(
  projectId: string,
  declarationId: string,
  tx: Tx = db,
): Promise<DeclaredSharedSecret | null> {
  const [row] = await declaredWhere(
    projectId,
    and(eq(orgSecretDeclarations.id, declarationId)),
    tx,
  );
  return row ?? null;
}

export async function declaredSharedByName(
  projectId: string,
  scope: string,
  name: string,
  tx: Tx = db,
): Promise<DeclaredSharedSecret | null> {
  const [row] = await declaredWhere(
    projectId,
    and(eq(orgSecrets.scope, scope), eq(orgSecrets.name, name)),
    tx,
  );
  return row ?? null;
}

export async function orgSecretValuesForScrub(
  projectId: string,
  refs: ReadonlySet<string>,
): Promise<Buffer[]> {
  const orgId = await projectOrgOf(projectId);
  if (orgId === null || refs.size === 0) return [];
  const rows = await db.select().from(orgSecrets).where(eq(orgSecrets.orgId, orgId));
  return rows.filter((r) => refs.has(secretRefOf(r.scope, r.name))).map((r) => r.valueEnc);
}

export async function orgSecretByName(
  tx: Tx,
  orgId: string,
  scope: string,
  name: string,
  lock: 'update' | 'share' | null = null,
): Promise<OrgSecretRow | null> {
  const q = tx
    .select()
    .from(orgSecrets)
    .where(and(eq(orgSecrets.orgId, orgId), eq(orgSecrets.scope, scope), eq(orgSecrets.name, name)))
    .limit(1);
  const [row] = lock ? await q.for(lock) : await q;
  return row ?? null;
}

export const listOrgSecretRows = (orgId: string) =>
  db
    .select()
    .from(orgSecrets)
    .where(eq(orgSecrets.orgId, orgId))
    .orderBy(orgSecrets.scope, orgSecrets.name);

export async function declarationsOf(tx: Tx, secretIds: readonly string[]) {
  if (secretIds.length === 0) return [];
  return tx
    .select()
    .from(orgSecretDeclarations)
    .where(inArray(orgSecretDeclarations.orgSecretId, [...secretIds]))
    .orderBy(orgSecretDeclarations.declaredAt);
}

export const listOrgSecretEvents = (orgId: string, limit: number) =>
  db
    .select()
    .from(orgSecretEvents)
    .where(eq(orgSecretEvents.orgId, orgId))
    .orderBy(desc(orgSecretEvents.at), desc(orgSecretEvents.id))
    .limit(limit);
