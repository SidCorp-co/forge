import { randomUUID } from 'node:crypto';
import {
  ORG_SECRET_EVENT_ACTS,
  type OrgSecretDeclarationView,
  type OrgSecretEventAct,
  type OrgSecretEventView,
  type OrgSecretRefusalCode,
  type OrgSecretView,
} from '@forge/contracts/org-secrets';
import { secretRefOf, TEST_SECRET_SCOPE } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import { shortAccountFieldOf } from '@forge/contracts/test-account-fields';
import { SCRUB_MIN_SECRET_LENGTH } from '@forge/observability';
import { and, eq } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { orgSecretDeclarations, orgSecretEvents, orgSecrets } from '../db/schema-org-secrets.js';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { encryptSecret, fingerprintSecret, isVaultConfigured } from '../integrations/index.js';
import { lockXact } from '../lib/advisory-lock.js';
import { projectOrgOf } from '../lib/authz.js';
import { refuser } from '../lib/refusal.js';
import { actorFor } from '../permissions/index.js';
import { ACCOUNT_FIELDS, parseActorSecret } from './actor-sign-in.js';
import {
  declarationsOf,
  holdsOwnSecret,
  listOrgSecretEvents,
  listOrgSecretRows,
  lockSecretRef,
  type OrgSecretRow,
  orgSecretByName,
} from './org-secrets-store.js';
import { checkSharedSignIns } from './shared-sign-in.js';
import { insertEvents } from './variables-store.js';

const refuse = refuser<OrgSecretRefusalCode>('ORG_SECRET_REFUSED');

const OTHER_DOORS: readonly string[] = [VARIABLE_SECRET_SCOPE, SUPPORT_OWNER_CREDENTIAL_SCOPE];

function personOf(userId: string, act: string) {
  const actor = actorFor(userId);
  if (actor.agency === 'agent') {
    throw refuse(
      'ORG_SECRET_AGENT_REFUSED',
      `${act} is a person's act: an agent credential changes no shared secret and no declaration of one, whatever it holds. Nothing was written.`,
    );
  }
  return { userId, tokenId: actor.tokenId };
}

const viewOf = (row: OrgSecretRow, declaredBy: string[]): OrgSecretView => ({
  ref: secretRefOf(row.scope, row.name),
  kind: row.scope === TEST_SECRET_SCOPE ? 'account-set' : 'secret',
  scope: row.scope,
  name: row.name,
  fingerprint: row.fingerprint,
  version: row.version,
  updatedAt: row.updatedAt.toISOString(),
  updatedBy: row.updatedBy,
  declaredBy,
});

async function declaringProjects(tx: Tx, row: OrgSecretRow): Promise<string[]> {
  const held = await declarationsOf(tx, [row.id]);
  const orgs = await Promise.all(held.map((d) => projectOrgOf(d.projectId, tx)));
  return held.filter((_, i) => orgs[i] === row.orgId).map((d) => d.projectId);
}

async function recordChange(
  tx: Tx,
  row: OrgSecretRow,
  act: OrgSecretEventAct,
  by: { userId: string; tokenId: string | null },
): Promise<void> {
  await tx.insert(orgSecretEvents).values({
    orgId: row.orgId,
    ref: secretRefOf(row.scope, row.name),
    act,
    actorId: by.userId,
    actorTokenId: by.tokenId,
  });
}

/**
 * An org account set (REQ-155 BC-13) is a test account's sign-in fields held under one name, read as
 * `forge-runner judge-login` reads an actor's secret; a path route is answered by each declaring
 * project's judged deployment. A brand or social account stays per product (BC-15).
 */
function accountSetRefusal(ref: string, value: string): void {
  const read = routeless(value) ? { why: 'it names no `loginRoute`' } : parseActorSecret(value);
  if (!('why' in read)) return;
  throw refuse(
    'ORG_ACCOUNT_SET_NOT_A_SIGN_IN',
    `${ref} is an org account set, a test account judge-login signs in with, and ${read.why}. Send one JSON object naming the account under one of ${ACCOUNT_FIELDS.join(', ')}, a \`password\` and a \`loginRoute\` (\`[POST ]/path\`, answered by the deployment each declaring project judges). A brand or social account is no account set: it stays in the project that uses it. Nothing was written.`,
    '/value',
  );
}

function routeless(value: string): boolean {
  try {
    const o: unknown = JSON.parse(value);
    return !!o && typeof o === 'object' && !Array.isArray(o) && !('loginRoute' in o);
  } catch {
    return false;
  }
}

export async function writeOrgSecret(input: {
  orgId: string;
  userId: string;
  scope: string;
  name: string;
  value: string;
}): Promise<OrgSecretView> {
  const { orgId, scope, name } = input;
  const by = personOf(input.userId, 'writing a shared secret');
  const ref = secretRefOf(scope, name);
  if (OTHER_DOORS.includes(scope)) {
    throw refuse(
      'ORG_SECRET_SCOPE_RESERVED',
      `scope \`${scope}\` holds another door's values (${OTHER_DOORS.join(', ')}), so no shared secret is named under it. Nothing was written.`,
      '/scope',
    );
  }
  if (input.value.trim() === '') {
    throw refuse(
      'ORG_SECRET_BLANK',
      `${ref} was given a value of blanks alone, which is no secret; send the value itself. Nothing was written.`,
      '/value',
    );
  }
  if (input.value.length < SCRUB_MIN_SECRET_LENGTH) {
    throw refuse(
      'ORG_SECRET_TOO_SHORT',
      `${ref} holds ${input.value.length} characters, and the log scrubber replaces only values of at least ${SCRUB_MIN_SECRET_LENGTH}; store a longer value. Nothing was written.`,
      '/value',
    );
  }
  const short = shortAccountFieldOf(input.value, SCRUB_MIN_SECRET_LENGTH);
  if (short !== null) {
    throw refuse(
      'ORG_SECRET_TOO_SHORT',
      `${ref} holds a \`${short}\` shorter than ${SCRUB_MIN_SECRET_LENGTH} characters, and a job's output is scrubbed of each field of an account only from ${SCRUB_MIN_SECRET_LENGTH}; store a longer one. Nothing was written.`,
      '/value',
    );
  }
  if (scope === TEST_SECRET_SCOPE) accountSetRefusal(ref, input.value);
  if (!isVaultConfigured()) {
    throw refuse(
      'ORG_SECRET_VAULT_NOT_CONFIGURED',
      'INTEGRATION_MASTER_KEY is not set on this core, so no value can be encrypted; nothing was written.',
    );
  }
  const valueEnc = encryptSecret(input.value);
  const fingerprint = fingerprintSecret(orgId, input.value);
  const view = await db.transaction(async (tx) => {
    await lockXact(tx, 'orgSecret', `${orgId}:${ref}`);
    const held = await orgSecretByName(tx, orgId, scope, name, 'update');
    const [row] = held
      ? await tx
          .update(orgSecrets)
          .set({
            valueEnc,
            fingerprint,
            version: held.version + 1,
            updatedBy: by.userId,
            updatedAt: new Date(),
          })
          .where(eq(orgSecrets.id, held.id))
          .returning()
      : await tx
          .insert(orgSecrets)
          .values({
            id: randomUUID(),
            orgId,
            scope,
            name,
            valueEnc,
            fingerprint,
            updatedBy: by.userId,
          })
          .returning();
    if (!row) throw new Error(`org secrets: the write of ${ref} returned no row`);
    await recordChange(tx, row, held ? 'updated' : 'created', by);
    return viewOf(row, await declaringProjects(tx, row));
  });
  const signIn: NonNullable<OrgSecretView['signIn']> = [];
  for (const projectId of view.declaredBy) {
    const checked = await checkSharedSignIns(projectId, 'org-write', checker(by), new Set([ref]));
    for (const c of checked.get(ref) ?? []) signIn.push({ projectId, ...c });
  }
  return { ...view, signIn };
}

const checker = (by: { userId: string; tokenId: string | null }) => ({
  ...by,
  agency: 'human' as const,
});

export async function removeOrgSecret(input: {
  orgId: string;
  userId: string;
  scope: string;
  name: string;
}): Promise<{ deleted: string }> {
  const by = personOf(input.userId, 'deleting a shared secret');
  const ref = secretRefOf(input.scope, input.name);
  await db.transaction(async (tx) => {
    const held = await orgSecretByName(tx, input.orgId, input.scope, input.name, 'update');
    if (!held) {
      throw refuse(
        'ORG_SECRET_NOT_FOUND',
        `organization ${input.orgId} holds no shared secret ${ref}.`,
      );
    }
    const declaring = await declaringProjects(tx, held);
    if (declaring.length > 0) {
      throw refuse(
        'ORG_SECRET_DECLARED',
        `${ref} is declared by project ${declaring.join(', ')}, so it is not deleted; remove each declaration with DELETE /api/projects/<id>/org-secrets/${input.scope}/${input.name}, or replace its value with PUT. Nothing was deleted.`,
      );
    }
    await tx.delete(orgSecrets).where(eq(orgSecrets.id, held.id));
    await recordChange(tx, held, 'deleted', by);
  });
  return { deleted: ref };
}

export async function readOrgSecrets(orgId: string): Promise<{ secrets: OrgSecretView[] }> {
  const rows = await listOrgSecretRows(orgId);
  return {
    secrets: await Promise.all(rows.map(async (r) => viewOf(r, await declaringProjects(db, r)))),
  };
}

export async function readOrgSecretAudit(orgId: string): Promise<{ events: OrgSecretEventView[] }> {
  const rows = await listOrgSecretEvents(orgId, 200);
  return {
    events: rows.map((e) => ({
      id: e.id,
      ref: e.ref,
      act: ORG_SECRET_EVENT_ACTS.find((a) => a === e.act) ?? 'updated',
      actor: e.actorId,
      at: e.at.toISOString(),
    })),
  };
}

export async function declareOrgSecret(input: {
  projectId: string;
  userId: string;
  scope: string;
  name: string;
}): Promise<OrgSecretDeclarationView> {
  const { projectId, scope, name } = input;
  const by = personOf(input.userId, 'declaring a shared secret');
  const ref = secretRefOf(scope, name);
  const declared = await db.transaction(async (tx) => {
    await lockSecretRef(tx, projectId, ref);
    const orgId = await projectOrgOf(projectId, tx);
    const secret = orgId === null ? null : await orgSecretByName(tx, orgId, scope, name, 'share');
    if (!secret) {
      throw refuse(
        'ORG_SECRET_NOT_FOUND',
        `the organization of project ${projectId} holds no shared secret ${ref}; an org admin stores one with PUT /api/orgs/<org id>/secrets/${scope}/${name}. Nothing was declared.`,
      );
    }
    if (await holdsOwnSecret(tx, projectId, scope, name)) {
      throw refuse(
        'ORG_SECRET_NAME_HELD',
        `project ${projectId} stores its own value under ${ref}, which the shared one would shadow; remove that value first at the variables door (DELETE /api/projects/${projectId}/variables/<its id>?baseVersion=<n>, both read from GET /api/projects/${projectId}/variables). Nothing was declared.`,
      );
    }
    const [added] = await tx
      .insert(orgSecretDeclarations)
      .values({ projectId, orgSecretId: secret.id, declaredBy: by.userId })
      .onConflictDoNothing()
      .returning();
    const [row] = added
      ? [added]
      : await tx
          .select()
          .from(orgSecretDeclarations)
          .where(
            and(
              eq(orgSecretDeclarations.projectId, projectId),
              eq(orgSecretDeclarations.orgSecretId, secret.id),
            ),
          );
    if (!row) throw new Error(`org secrets: the declaration of ${ref} returned no row`);
    if (added) await auditDeclaration(tx, 'created', row.id, projectId, ref, secret.id, by);
    return { id: row.id, ref, declaredAt: row.declaredAt.toISOString() };
  });
  // a declaration made again is how a project re-runs the check (ISS-2413 c9)
  const checked = await checkSharedSignIns(projectId, 'declaration', checker(by), new Set([ref]));
  return { ...declared, signIn: checked.get(ref) ?? [] };
}

async function auditDeclaration(
  tx: Tx,
  act: 'created' | 'deleted',
  declarationId: string,
  projectId: string,
  ref: string,
  orgSecretId: string,
  by: { userId: string; tokenId: string | null },
): Promise<void> {
  await insertEvents(tx, [
    {
      projectId,
      variableId: declarationId,
      act,
      key: ref,
      environment: null,
      actorId: by.userId,
      actorTokenId: by.tokenId,
      agency: 'human',
      detail: { declaration: true, shared: { orgSecretId } },
    },
  ]);
}

export async function removeOrgSecretDeclaration(input: {
  projectId: string;
  userId: string;
  scope: string;
  name: string;
}): Promise<{ removed: string }> {
  const { projectId, scope, name } = input;
  const by = personOf(input.userId, 'removing a declaration');
  const ref = secretRefOf(scope, name);
  await db.transaction(async (tx) => {
    const [held] = await tx
      .select({ id: orgSecretDeclarations.id, secretId: orgSecrets.id })
      .from(orgSecretDeclarations)
      .innerJoin(orgSecrets, eq(orgSecrets.id, orgSecretDeclarations.orgSecretId))
      .where(
        and(
          eq(orgSecretDeclarations.projectId, projectId),
          eq(orgSecrets.scope, scope),
          eq(orgSecrets.name, name),
        ),
      )
      .limit(1);
    if (!held) {
      throw refuse(
        'ORG_SECRET_NOT_DECLARED',
        `project ${projectId} declares no shared secret ${ref}; nothing was removed.`,
      );
    }
    await tx.delete(orgSecretDeclarations).where(eq(orgSecretDeclarations.id, held.id));
    await auditDeclaration(tx, 'deleted', held.id, projectId, ref, held.secretId, by);
  });
  return { removed: ref };
}
