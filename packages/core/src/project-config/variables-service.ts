// A project's environment variables (REQ-80, design `environment-variables` r3): listed with
// secrets masked (BC-1), changed only by a holder of env.manage and audited by fingerprint (BC-2),
// proposed by agents and decided by a holder (BC-6). Values go into the one secret store and leave it
// only on an explicit reveal by a person, or at the run door (`variables-run-door.ts`).

import { randomUUID } from 'node:crypto';
import {
  type CreateVariableRequest,
  ENV_MANAGE,
  MASKED_VARIABLE_TYPES,
  type UpdateVariableRequest,
  type VariableEventView,
  type VariableRefusalCode,
  type VariableType,
  type VariableView,
} from '@forge/contracts/variables';
import { db, type Tx } from '../db/client.js';
import {
  decryptSecret,
  encryptSecret,
  fingerprintSecret,
  isVaultConfigured,
} from '../integrations/index.js';
import { loadProjectAccess, type ProjectAccess } from '../lib/authz.js';
import { isUniqueViolation } from '../lib/db-errors.js';
import { RefusalError, refuser } from '../lib/refusal.js';
import {
  actorFor,
  actsAsMaster,
  holds,
  isMasterCredential,
  requireDeclaredOn,
} from '../permissions/index.js';
import { readGateProfile } from './gates.js';
import { actingDeclarations } from './acting-secret-door.js';
import { environmentsOf } from './release-path.js';
import { actingSecretDoor, secretValueDoors } from './secret-value-door.js';
import { listTestingProfiles, readProjectConfig } from './service.js';
import { tierActExceeds, tierDecisionOf } from './tiers.js';
import { issueOf, noteOnIssue } from './variables-issue.js';
import { refuseNamedSecretRemoval, writeNamedSecret } from './variables-named-secret.js';
import { type DeclaredEnvironment, writeRefusals } from './variables-rules.js';
import { refuseSharedSecretWrite, sharedSecretViews } from './variables-shared.js';
import {
  deleteVariable,
  type EventInput,
  insertEvents,
  insertVariable,
  listAllValues,
  listEvents,
  listProposals,
  namedSecretRefOf,
  putValue,
  updateVariable,
  type VariableRow,
  valueNameOf,
  valuesOf,
  variableAt,
  variableById,
} from './variables-store.js';

export const refuse = refuser<VariableRefusalCode>('VARIABLE_REFUSED');

/** Where an agent reads a value: inside a run, never at a project route (BC-6). */
export const RUN_DOOR = 'GET /api/jobs/<run id>/variables/<environment>';

/** Who a write is recorded as: an account, or none where a one-time write URL made it (ISS-1348). */
export interface Writer {
  userId: string | null;
  agency: 'human' | 'agent';
  tokenId: string | null;
}

export interface Caller extends Writer {
  userId: string;
  access: ProjectAccess;
}

export async function callerOf(projectId: string, userId: string): Promise<Caller> {
  const access = await loadProjectAccess(projectId, userId);
  const actor = actorFor(userId);
  return {
    userId,
    access,
    agency: actor.agency === 'agent' ? 'agent' : 'human',
    tokenId: actor.tokenId,
  };
}

/** Where a write lands: an environment scope, or a variable not found (its own refusal follows). */
export type WriteTarget = { environment: string | null } | { absent: true };

/**
 * A person holding env.manage may write directly; an agent credential proposes instead (BC-6), except
 * the project's own master on an environment whose tier the project's policy lets an agent configure
 * (its tier policy, ISS-2034; the org's starting policy lets it on sandbox and development, REQ-129
 * BC-1). The master is read off the credential (`isMasterCredential`) and holds nothing under a strict
 * project; its write is audited as an agent's by the same door.
 */
export async function requireWriter(
  caller: Caller,
  act: string,
  target?: WriteTarget,
): Promise<void> {
  const projectId = caller.access.projectId;
  if (target && caller.agency === 'agent' && isMasterCredential(caller.access, 'agent')) {
    const profile = await readGateProfile(projectId);
    if (actsAsMaster(caller.access, { agency: 'agent', profile })) {
      if ('absent' in target) return;
      const named = (await declaredEnvironments(projectId)).map((e) => e.name);
      if (target.environment !== null && !named.includes(target.environment)) {
        throw refuse(
          'VARIABLE_ENVIRONMENT_UNKNOWN',
          `${act} names environment \`${target.environment}\`, which this project does not declare (it declares ${named.map((n) => `\`${n}\``).join(', ') || 'none'}): there is no such environment to write or propose on; name one it declares.`,
          '/environment',
        );
      }
      const decision = await tierDecisionOf(
        projectId,
        { kind: 'environment', name: target.environment },
        'configure',
      );
      if (decision.reach === 'allow') return;
      throw tierActExceeds(
        decision,
        `a holder of ${ENV_MANAGE}`,
        decision.reach === 'approval'
          ? `Propose it on the issue that needs it with POST /api/projects/${projectId}/variables/proposals; it takes effect when a holder of ${ENV_MANAGE} approves it.`
          : undefined,
      );
    }
  }
  await requireDeclaredOn(projectId, caller.userId, ENV_MANAGE, act);
  if (caller.agency === 'agent') {
    throw refuse(
      'VARIABLE_AGENT_PROPOSES',
      `${act} is a person's act: an agent credential writes no variable directly, whatever it holds, except the project's master on an environment of its own project whose tier the project's policy lets an agent configure. Propose the change on the issue that needs it with POST /api/projects/${projectId}/variables/proposals; it takes effect when a holder of ${ENV_MANAGE} approves it.`,
    );
  }
}

export function requireVault(): void {
  if (!isVaultConfigured()) {
    throw refuse(
      'VARIABLE_VAULT_NOT_CONFIGURED',
      'INTEGRATION_MASTER_KEY is not set on this core, so no variable value can be encrypted or read; nothing was written.',
    );
  }
}

export function throwAll(
  refusals: readonly { code: string; path: string; detail: string }[],
): void {
  if (refusals.length > 0) throw new RefusalError(refusals, 'VARIABLE_REFUSED');
}

/** The environments the project document declares, by name and tier. */
export async function declaredEnvironments(projectId: string): Promise<DeclaredEnvironment[]> {
  const held = await readProjectConfig(projectId);
  if (!held) return [];
  return environmentsOf(held.document).map((e) => ({
    name: e.name,
    tier: e.declaration.tier,
    deploysFrom: e.declaration.deploysFrom,
  }));
}

export const eventOf = (
  caller: Writer,
  row: { projectId: string; key: string; environment: string | null },
  act: EventInput['act'],
  more: Partial<EventInput> = {},
): EventInput => ({
  projectId: row.projectId,
  variableId: null,
  act,
  key: row.key,
  environment: row.environment,
  actorId: caller.userId,
  actorTokenId: caller.tokenId,
  agency: caller.agency,
  ...more,
});

export function decrypted(row: { key: string }, enc: Buffer | undefined): string {
  if (!enc) {
    throw refuse(
      'VARIABLE_VALUE_UNREADABLE',
      `${row.key} names a value the store does not hold; write the variable again.`,
    );
  }
  try {
    return decryptSecret(enc);
  } catch (err) {
    throw refuse(
      'VARIABLE_VALUE_UNREADABLE',
      `${row.key} is stored but does not decrypt under this core's INTEGRATION_MASTER_KEY (${err instanceof Error ? err.message : String(err)}); write it again.`,
    );
  }
}

export async function heldValue(row: VariableRow, tx: Tx = db): Promise<string> {
  const values = await valuesOf(row.projectId, [row.secretName], tx, row.secretScope);
  return decrypted(row, values.get(row.secretName));
}

function view(row: VariableRow, value: string | null): VariableView {
  return {
    id: row.id,
    key: row.key,
    ref: namedSecretRefOf(row),
    sensitive: MASKED_VARIABLE_TYPES.includes(row.type),
    environment: row.environment,
    type: row.type,
    protected: row.protected,
    fingerprint: row.fingerprint,
    version: row.version,
    value,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
  };
}

/** Where each named secret's value is read by an agent: its testing profiles' doors and the acting one. */
async function withValueDoors(projectId: string, views: VariableView[]): Promise<VariableView[]> {
  if (!views.some((v) => v.ref !== null)) return views;
  const [profiles, acting] = await Promise.all([
    listTestingProfiles(projectId),
    actingDeclarations(projectId),
  ]);
  return views.map((v) => {
    if (v.ref === null) return v;
    const ref = `secret://${v.ref}`;
    const acts = acting.some((a) => a.secret === ref);
    return {
      ...v,
      valueAt: [
        ...secretValueDoors(profiles, ref),
        ...(acts ? [actingSecretDoor(projectId, ref)] : []),
      ],
    };
  });
}

/** Every variable of the project: names to any reader, plain values to a person holding env.manage (BC-1, BC-6). */
export async function readVariables(projectId: string, userId: string) {
  const caller = await callerOf(projectId, userId);
  await requireDeclaredOn(projectId, userId, 'project.read', 'reading the project’s variables');
  const rows = await listAllValues(projectId);
  const seesPlain =
    caller.agency === 'human' && holds(caller.access, ENV_MANAGE) && isVaultConfigured();
  const shown = seesPlain ? rows.filter((r) => r.type === 'plain') : [];
  const values = await valuesOf(
    projectId,
    shown.map((r) => r.secretName),
  );
  const proposals = await listProposals(projectId);
  return {
    variables: [
      ...(await withValueDoors(projectId, [
        ...rows.map((r) =>
          view(r, seesPlain && r.type === 'plain' ? decrypted(r, values.get(r.secretName)) : null),
        ),
        ...(await sharedSecretViews(projectId)),
      ])),
    ],
    environments: await declaredEnvironments(projectId),
    canManage: holds(caller.access, ENV_MANAGE) && caller.agency === 'human',
    proposalsWaiting: proposals.filter((p) => p.status === 'proposed').length,
    says: `a sensitive value (type secret or file, and every project secret, listed with its ref) is never listed: a person holding ${ENV_MANAGE} reveals one with GET /api/projects/${projectId}/variables/<variable>/reveal; a named secret is written at PUT /api/projects/${projectId}/variables/secrets/<scope>/<name> and lists in \`valueAt\` the doors its value is read at; a run reads the variables of the environment it targets at ${RUN_DOOR}. The project's own master writes the variables of an environment whose tier its policy lets an agent configure (the org's starting policy: sandbox and development) directly with POST /api/projects/${projectId}/variables { key, value, environment, type, protected, issue: <the issue that needs it> } (PUT and DELETE take issue too), and the write is noted on that issue by core; any other agent, or a master on another environment, proposes a change at POST /api/projects/${projectId}/variables/proposals. An environment on a forge-ops compose target gets its variables in that target's env file, server-side, from POST /api/projects/${projectId}/environments/<environment>/variables/sync or a deploy through POST /api/projects/${projectId}/environments/<environment>/forge-ops/deploy: never copy a value by hand. A key not listed here may be stored in another project you can read: GET /api/projects/${projectId}/variables/stored-where?q=<its name> looks across them before you call it missing.`,
  };
}

interface SetInput {
  key: string;
  environment: string | null;
  type: VariableType;
  protected: boolean;
  value: string;
}

/** Store a value at a key and scope, creating the variable or replacing the one held there. */
export async function setIn(
  tx: Tx,
  projectId: string,
  caller: Writer,
  input: SetInput,
  act: {
    create: 'created' | 'approved';
    update: 'updated' | 'approved';
    detail?: Record<string, unknown>;
  },
): Promise<VariableRow> {
  const fingerprint = fingerprintSecret(projectId, input.value);
  const held = await variableAt(tx, projectId, input.key, input.environment);
  if (held) {
    await putValue(tx, projectId, held.secretName, encryptSecret(input.value));
    const row = await updateVariable(tx, held.id, {
      type: input.type,
      protected: input.protected,
      fingerprint,
      version: held.version + 1,
      userId: caller.userId,
    });
    await insertEvents(tx, [
      eventOf(caller, row, act.update, {
        variableId: row.id,
        oldFingerprint: held.fingerprint,
        newFingerprint: fingerprint,
        detail: { ...act.detail, type: row.type, protected: row.protected },
      }),
    ]);
    return row;
  }
  const id = randomUUID();
  await putValue(tx, projectId, valueNameOf('v', id), encryptSecret(input.value));
  const row = await insertVariable(tx, {
    id,
    projectId,
    ...input,
    fingerprint,
    userId: caller.userId,
  });
  await insertEvents(tx, [
    eventOf(caller, row, act.create, {
      variableId: row.id,
      newFingerprint: fingerprint,
      detail: { ...act.detail, type: row.type, protected: row.protected },
    }),
  ]);
  return row;
}

/** `POST /api/projects/:id/variables` (BC-2). */
export async function createVariable(
  projectId: string,
  userId: string,
  req: CreateVariableRequest,
) {
  const caller = await callerOf(projectId, userId);
  await requireWriter(caller, 'adding a variable', { environment: req.environment });
  requireVault();
  const { issue: issueRef, ...input } = req;
  throwAll(writeRefusals(input, await declaredEnvironments(projectId)));
  const issueId = issueRef === undefined ? null : await issueOf(projectId, issueRef);
  try {
    const row = await db.transaction(async (tx) => {
      if (await variableAt(tx, projectId, req.key, req.environment)) {
        throw refuse(
          'VARIABLE_EXISTS',
          `this project already holds ${req.key} scoped to ${req.environment === null ? 'every environment' : `environment \`${req.environment}\``}; change that one with PUT /api/projects/${projectId}/variables/<variable>.`,
          '/key',
        );
      }
      const written = await setIn(tx, projectId, caller, input, {
        create: 'created',
        update: 'updated',
        ...(issueId ? { detail: { issue: issueId } } : {}),
      });
      await noteOnIssue(tx, caller, issueId, 'added', written, written.fingerprint);
      return written;
    });
    return view(row, null);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw refuse(
        'VARIABLE_EXISTS',
        `${req.key} was added at that scope while this write ran; read the list again.`,
        '/key',
      );
    }
    throw err;
  }
}

export async function heldOrRefuse(tx: Tx, projectId: string, id: string): Promise<VariableRow> {
  const row = await variableById(tx, projectId, id, true);
  if (!row) await refuseSharedSecretWrite(projectId, id, tx);
  if (!row) throw refuse('VARIABLE_NOT_FOUND', `this project holds no variable ${id}.`);
  return row;
}

function staleOrNot(row: VariableRow, baseVersion: number): void {
  if (row.version !== baseVersion) {
    throw refuse(
      'VARIABLE_STALE',
      `${row.key} is at version ${row.version}, not ${baseVersion}, which this change was read against; read it again.`,
      '/baseVersion',
    );
  }
}

async function targetOf(projectId: string, id: string): Promise<WriteTarget> {
  const row = await variableById(db, projectId, id, false);
  return row ? { environment: row.environment } : { absent: true };
}

/** `PUT /api/projects/:id/variables/:variable`: value, type or protection, against the version read (BC-2). */
export async function changeVariable(
  projectId: string,
  userId: string,
  id: string,
  req: UpdateVariableRequest,
) {
  const caller = await callerOf(projectId, userId);
  await requireWriter(caller, 'changing a variable', await targetOf(projectId, id));
  requireVault();
  const environments = await declaredEnvironments(projectId);
  const issueId = req.issue === undefined ? null : await issueOf(projectId, req.issue);
  const peeked = await variableById(db, projectId, id, false);
  if (peeked && namedSecretRefOf(peeked) !== null) {
    staleOrNot(peeked, req.baseVersion);
    await writeNamedSecret(caller, peeked, req, issueId);
    return db.transaction(async (tx) => {
      const written = await heldOrRefuse(tx, projectId, id);
      await noteOnIssue(tx, caller, issueId, 'changed', written, written.fingerprint);
      return view(written, null);
    });
  }
  const row = await db.transaction(async (tx) => {
    const held = await heldOrRefuse(tx, projectId, id);
    staleOrNot(held, req.baseVersion);
    const type = req.type ?? held.type;
    const isProtected = req.protected ?? held.protected;
    const maskedNow =
      MASKED_VARIABLE_TYPES.includes(type) && !MASKED_VARIABLE_TYPES.includes(held.type);
    const judged = req.value ?? (maskedNow ? await heldValue(held, tx) : undefined);
    throwAll(
      writeRefusals(
        {
          key: held.key,
          environment: held.environment,
          type,
          protected: isProtected,
          value: judged,
        },
        environments,
      ),
    );
    const changed = [
      ...(req.value !== undefined ? ['value'] : []),
      ...(type !== held.type ? ['type'] : []),
      ...(isProtected !== held.protected ? ['protected'] : []),
    ];
    const fingerprint =
      req.value === undefined ? held.fingerprint : fingerprintSecret(projectId, req.value);
    if (req.value !== undefined)
      await putValue(tx, projectId, held.secretName, encryptSecret(req.value));
    const updated = await updateVariable(tx, held.id, {
      type,
      protected: isProtected,
      fingerprint,
      version: held.version + 1,
      userId,
    });
    await insertEvents(tx, [
      eventOf(caller, updated, 'updated', {
        variableId: updated.id,
        oldFingerprint: held.fingerprint,
        newFingerprint: fingerprint,
        detail: { changed, type, protected: isProtected, ...(issueId ? { issue: issueId } : {}) },
      }),
    ]);
    await noteOnIssue(tx, caller, issueId, 'changed', updated, fingerprint);
    return updated;
  });
  return view(row, null);
}

/** `DELETE /api/projects/:id/variables/:variable?baseVersion=n`: the variable and its value (BC-2). */
export async function removeVariable(
  projectId: string,
  userId: string,
  id: string,
  baseVersion: number,
  issue?: string,
) {
  const caller = await callerOf(projectId, userId);
  await requireWriter(caller, 'deleting a variable', await targetOf(projectId, id));
  const issueId = issue === undefined ? null : await issueOf(projectId, issue);
  await db.transaction(async (tx) => {
    const held = await heldOrRefuse(tx, projectId, id);
    staleOrNot(held, baseVersion);
    const secret = namedSecretRefOf(held) !== null;
    if (secret) await refuseNamedSecretRemoval(held);
    await deleteVariable(tx, held);
    await insertEvents(tx, [
      eventOf(caller, held, 'deleted', {
        variableId: held.id,
        oldFingerprint: held.fingerprint,
        ...(secret || issueId
          ? {
              detail: {
                ...(secret ? { secret: true } : {}),
                ...(issueId ? { issue: issueId } : {}),
              },
            }
          : {}),
      }),
    ]);
    await noteOnIssue(tx, caller, issueId, 'deleted', held, held.fingerprint);
  });
  return { deleted: id };
}

/** `GET /api/projects/:id/variables/events`: the audit, newest first, with no value in it (BC-2). */
export async function readVariableEvents(
  projectId: string,
  userId: string,
): Promise<{ events: VariableEventView[] }> {
  await requireDeclaredOn(projectId, userId, 'project.read', 'reading the variables audit');
  const rows = await listEvents(projectId, 200);
  return {
    events: rows.map((e) => ({
      id: e.id,
      act: e.act,
      key: e.key,
      environment: e.environment,
      actor: e.actorId,
      agency: e.agency === 'human' || e.agency === 'agent' ? e.agency : null,
      oldFingerprint: e.oldFingerprint,
      newFingerprint: e.newFingerprint,
      detail: e.detail,
      at: e.at.toISOString(),
    })),
  };
}
