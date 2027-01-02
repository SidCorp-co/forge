// A project's environment variables (REQ-80, design `environment-variables` r3): listed with
// secrets masked (BC-1), changed by a credential holding env.manage, person or agent, and audited by
// fingerprint with who and which credential (BC-2). A sensitive value takes no approval step
// (ISS-2359): it leaves the one store only on a logged reveal or at the run door (`variables-run-door.ts`).

import { randomUUID } from 'node:crypto';
import { parseSecretRef } from '@forge/contracts/project-config';
import {
  type CreateVariableRequest,
  ENV_MANAGE,
  type UpdateVariableRequest,
  type VariableRefusalCode,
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
import { projectConfigPorts } from './ports.js';
import { environmentsOf } from './release-path.js';
import { readProjectConfig } from './service.js';
import { variableWords } from './tier-approvals.js';
import { admittedAt, tierActExceeds, tierDecisionOf } from './tiers.js';
import { issueOf, noteOnIssue } from './variables-issue.js';
import {
  createNamedSecret,
  refuseNamedSecretRemoval,
  writeNamedSecret,
} from './variables-named-secret.js';
import { type DeclaredEnvironment, writeRefusals } from './variables-rules.js';
import { refuseSharedSecretWrite, sharedSecretViews } from './variables-shared.js';
import {
  deleteVariable,
  type EventInput,
  insertEvents,
  insertVariable,
  listAllValues,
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
import { withValueDoors } from './variables-value-doors.js';
import { view } from './variables-view.js';
import { callerWrites, recordWriter, refuseSensitiveWriter } from './variables-writes.js';

export const refuse = refuser<VariableRefusalCode>('VARIABLE_REFUSED');

/** Where an agent reads a value: inside a run, never at a project route (BC-6). */
export const RUN_DOOR = 'GET /api/jobs/<run id>/variables/<environment>';

/** Who a write is recorded as: an account, or none where a one-time write URL made it (ISS-1348). */
export interface Writer {
  userId: string | null;
  /** null where the write names no account and its kind cannot be known (a bearer write address, ISS-2430 c3). */
  agency: 'human' | 'agent' | null;
  tokenId: string | null;
}

export interface Caller extends Writer {
  userId: string;
  agency: 'human' | 'agent';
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

/** Where a write lands: an environment scope and whether its value is sensitive, or a variable not found. */
export type WriteTarget =
  | { environment: string | null; sensitive: boolean; key?: string }
  | { absent: true };

/**
 * A credential holding env.manage writes directly, a person's or an agent's (ISS-2359: the right is
 * the approval, logged with who and which credential). Outside strict, the project's own master
 * writes a sensitive value anywhere declared, and a plain one where its tier lets an agent (ISS-2034).
 * Past that tier a plain change is proposed (BC-6); a sensitive value never is.
 */
export async function requireWriter(caller: Caller, act: string, target?: WriteTarget) {
  await admitWriter(caller, act, target);
  await recordWriter(caller, act, target);
}

export async function admitWriter(
  caller: Caller,
  act: string,
  target?: WriteTarget,
): Promise<void> {
  const projectId = caller.access.projectId;
  if (holds(caller.access, ENV_MANAGE)) {
    await requireDeclaredOn(projectId, caller.userId, ENV_MANAGE, act);
    return;
  }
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
      if (target.sensitive) return;
      const decision = await tierDecisionOf(
        projectId,
        { kind: 'environment', name: target.environment },
        'configure',
      );
      if (await admittedAt(projectId, decision, variableWords(target), act)) return;
      throw tierActExceeds(
        decision,
        `a holder of ${ENV_MANAGE}`,
        decision.reach === 'approval'
          ? `Or propose this plain change on the issue that needs it with POST /api/projects/${projectId}/variables/proposals. A secret or file value you write here directly.`
          : undefined,
      );
    }
  }
  if (caller.agency === 'agent' && target && !('absent' in target) && !target.sensitive) {
    throw refuse(
      'VARIABLE_AGENT_PROPOSES',
      `${act} needs ${ENV_MANAGE}, which this agent credential does not hold: propose the plain change on the issue that needs it with POST /api/projects/${projectId}/variables/proposals; it takes effect when a holder of ${ENV_MANAGE} approves it.`,
    );
  }
  if (target && !('absent' in target) && target.sensitive) await refuseSensitiveWriter(caller, act);
  await requireDeclaredOn(projectId, caller.userId, ENV_MANAGE, act);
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

/** Every variable of the project: names to any reader, plain values to a person holding env.manage (BC-1, BC-6). */
export async function readVariables(projectId: string, userId: string) {
  const caller = await callerOf(projectId, userId);
  await requireDeclaredOn(projectId, userId, 'project.read', 'reading the project’s variables');
  const rows = await listAllValues(projectId);
  const seesPlain = holds(caller.access, ENV_MANAGE) && isVaultConfigured();
  const shown = seesPlain ? rows.filter((r) => !r.secret) : [];
  const values = await valuesOf(
    projectId,
    shown.map((r) => r.secretName),
  );
  const proposals = await listProposals(projectId);
  const environments = await declaredEnvironments(projectId);
  const { requests, groups } = await projectConfigPorts().secretSlots(projectId);
  const { writes, says } = await callerWrites(
    caller,
    environments.map((e) => e.name),
  );
  return {
    variables: [
      ...(await withValueDoors(projectId, [
        ...rows.map((r) =>
          view(r, seesPlain && !r.secret ? decrypted(r, values.get(r.secretName)) : null),
        ),
        ...(await sharedSecretViews(projectId)),
      ])),
    ],
    environments,
    canManage: holds(caller.access, ENV_MANAGE),
    requests,
    groups,
    writes,
    proposalsWaiting: proposals.filter((p) => p.status === 'proposed').length,
    says: `${says} \`writes\` is what you may write, per environment; \`canManage\` answers ${ENV_MANAGE} alone, never whether you can store a secret. A secret value (secret: true, every project secret among them, listed with its ref) is never listed and never proposed: a credential holding ${ENV_MANAGE}, a person's or an agent's, writes it directly with POST /api/projects/${projectId}/variables and reads it with GET /api/projects/${projectId}/variables/<variable>/reveal, each write and read logged with who, which credential and when at GET /api/projects/${projectId}/variables/events, never the value. Outside strict the project's own master writes a secret value on any environment it declares, and a plain one where its tier policy lets an agent configure it (the org's starting policy: sandbox and development); name the issue that needs it ({ key, value, environment, secret, protected, issue }; PUT and DELETE take issue too) and core notes the write there. Any other plain change by an agent without ${ENV_MANAGE} is proposed at POST /api/projects/${projectId}/variables/proposals. A named secret is an entry of this same route, keyed secret://<scope>/<name>: added by POST with that key, its value changed by PUT /api/projects/${projectId}/variables/<variable>, its sign-in keys merged by PATCH there with { set } (the project-admin rule of a secret applies on top), and it lists in \`valueAt\` the doors its value is read at; a run reads the variables of the environment it targets at ${RUN_DOOR}. An environment on a forge-ops compose target gets its variables in that target's env file, server-side, from POST /api/projects/${projectId}/environments/<environment>/variables/sync or a deploy through POST /api/projects/${projectId}/environments/<environment>/forge-ops/deploy: never copy a value by hand. A key not listed here may be stored in another project you can read: GET /api/projects/${projectId}/variables/stored-where?q=<its name> looks across them before you call it missing.`,
  };
}

interface SetInput {
  key: string;
  environment: string | null;
  secret: boolean;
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
      secret: input.secret,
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
        detail: { ...act.detail, secret: row.secret, protected: row.protected },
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
      detail: { ...act.detail, secret: row.secret, protected: row.protected },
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
  const variablesRule = () =>
    requireWriter(caller, 'adding a variable', {
      environment: req.environment,
      sensitive: req.secret,
      key: req.key,
    });
  const named = parseSecretRef(req.key);
  if (!named) await variablesRule();
  requireVault();
  const { issue: issueRef, ...input } = req;
  const issueId = issueRef === undefined ? null : await issueOf(projectId, issueRef);
  if (named) return createNamedSecret(caller, projectId, named, req, issueId, variablesRule);
  throwAll(writeRefusals(input, await declaredEnvironments(projectId)));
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

async function targetOf(projectId: string, id: string, secret?: boolean): Promise<WriteTarget> {
  const row = await variableById(db, projectId, id, false);
  if (!row) return { absent: true };
  return {
    environment: row.environment,
    sensitive: row.secret || secret === true,
    key: row.key,
  };
}

/** `PUT /api/projects/:id/variables/:variable`: value, secret or protection, against the version read (BC-2). */
export async function changeVariable(
  projectId: string,
  userId: string,
  id: string,
  req: UpdateVariableRequest,
) {
  const caller = await callerOf(projectId, userId);
  const peeked = await variableById(db, projectId, id, false);
  const named = peeked !== null && namedSecretRefOf(peeked) !== null;
  const variablesRule = async () =>
    requireWriter(caller, 'changing a variable', await targetOf(projectId, id, req.secret));
  if (!named) await variablesRule();
  requireVault();
  const environments = await declaredEnvironments(projectId);
  const issueId = req.issue === undefined ? null : await issueOf(projectId, req.issue);
  if (peeked && named) {
    staleOrNot(peeked, req.baseVersion);
    const said = await writeNamedSecret(caller, peeked, req, issueId, variablesRule);
    return db.transaction(async (tx) => {
      const written = await heldOrRefuse(tx, projectId, id);
      await noteOnIssue(tx, caller, issueId, 'changed', written, written.fingerprint);
      return { ...view(written, null), ...said };
    });
  }
  const row = await db.transaction(async (tx) => {
    const held = await heldOrRefuse(tx, projectId, id);
    staleOrNot(held, req.baseVersion);
    const secret = req.secret ?? held.secret;
    const isProtected = req.protected ?? held.protected;
    const maskedNow = secret && !held.secret;
    const judged = req.value ?? (maskedNow ? await heldValue(held, tx) : undefined);
    throwAll(
      writeRefusals(
        {
          key: held.key,
          environment: held.environment,
          secret,
          protected: isProtected,
          value: judged,
        },
        environments,
      ),
    );
    const changed = [
      ...(req.value !== undefined ? ['value'] : []),
      ...(secret !== held.secret ? ['secret'] : []),
      ...(isProtected !== held.protected ? ['protected'] : []),
    ];
    const fingerprint =
      req.value === undefined ? held.fingerprint : fingerprintSecret(projectId, req.value);
    if (req.value !== undefined)
      await putValue(tx, projectId, held.secretName, encryptSecret(req.value));
    const updated = await updateVariable(tx, held.id, {
      secret,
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
        detail: { changed, secret, protected: isProtected, ...(issueId ? { issue: issueId } : {}) },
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
