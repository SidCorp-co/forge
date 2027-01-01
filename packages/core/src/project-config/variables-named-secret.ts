// A named secret (`secret://<scope>/<name>`) as an entry of the one variables route (ISS-2411).

import { secretRefOf } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import type {
  CreateVariableRequest,
  UpdateVariableRequest,
  VariableRefusalCode,
} from '@forge/contracts/variables';
import { db } from '../db/client.js';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { RefusalError, refuser } from '../lib/refusal.js';
import { namedSecretWriteDoor } from './named-secret-door.js';
import { type SecretWriteOutcome, type SignInCheck, writeSecret } from './secret-write.js';
import { requireSecretWriter } from './secret-writer.js';
import { secretInUseRefusals } from './service.js';
import { noteOnIssue } from './variables-issue.js';
import { namedSecretRow, type VariableRow } from './variables-store.js';
import { view } from './variables-view.js';

const refuse = refuser<VariableRefusalCode>('VARIABLE_REFUSED');

const ownerDoor = (row: VariableRow, act: 'written' | 'removed') =>
  `${row.key} holds the owner's credential a support room acts in a product with, which is ${act} only at ${act === 'written' ? 'PUT' : 'DELETE'} /api/projects/${row.projectId}/support/owner-credentials/<support-api binding id>. Nothing was changed.`;

function refuseShape(row: VariableRow, req: UpdateVariableRequest): void {
  if (row.secretScope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    throw refuse('VARIABLE_NAMED_SECRET', ownerDoor(row, 'written'));
  }
  if (req.secret === false || (req.protected !== undefined && req.protected !== false)) {
    throw refuse(
      'VARIABLE_NAMED_SECRET',
      `${row.key} is a project secret: it stays secret, on every environment and unprotected, so only its value changes; send { baseVersion, value }, or merge sign-in keys into it with PATCH /api/projects/${row.projectId}/variables/${row.id} { set }. Nothing was changed.`,
      req.secret === false ? '/secret' : '/protected',
    );
  }
  if (req.value === undefined) {
    throw refuse(
      'VARIABLE_NAMED_SECRET',
      `${row.key} is a project secret, and a change to it is a new value: send { baseVersion, value }. Nothing was changed.`,
      '/value',
    );
  }
}

type NamedCaller = { userId: string; tokenId: string | null; agency: 'human' | 'agent' };

async function requireNamedWriter(
  caller: NamedCaller,
  projectId: string,
  at: { scope: string; name: string },
  variable?: string,
) {
  return requireSecretWriter({
    projectId,
    userId: caller.userId,
    agency: caller.agency,
    ...at,
    ...(variable && { variable }),
  });
}

/** What a named secret's write answers beside its row: its sign-in checks, and any warning (ISS-2413 c8). */
export type NamedSecretSaid = { signIn: SignInCheck[]; warnings?: string[] };

function writtenOrThrow(outcome: SecretWriteOutcome): NamedSecretSaid {
  if (outcome.ok) {
    const { signIn, warnings } = outcome;
    return warnings.length > 0 ? { signIn, warnings } : { signIn };
  }
  if ('refusals' in outcome) throw new RefusalError(outcome.refusals, 'VARIABLE_REFUSED');
  throw refuse(
    'VARIABLE_VAULT_NOT_CONFIGURED',
    'INTEGRATION_MASTER_KEY is not set on this core, so no variable value can be encrypted or read; nothing was written.',
  );
}

const viaOf = (lane: 'admin' | 'master', issueId: string | null) => ({
  via: lane === 'master' ? 'master-new-testing-secret' : 'variables',
  ...(issueId ? { issue: issueId } : {}),
});

export async function writeNamedSecret(
  caller: NamedCaller,
  row: VariableRow,
  req: UpdateVariableRequest,
  issueId: string | null,
  variablesRule: () => Promise<void>,
): Promise<NamedSecretSaid> {
  refuseShape(row, req);
  const at = { scope: row.secretScope, name: row.secretName };
  const lane = await requireNamedWriter(caller, row.projectId, at, row.id);
  await variablesRule();
  return writtenOrThrow(
    await writeSecret({
      projectId: row.projectId,
      ...at,
      value: req.value as string,
      actor: { id: caller.userId, tokenId: caller.tokenId, agency: caller.agency },
      detail: viaOf(lane, issueId),
    }),
  );
}

function refuseNewShape(
  projectId: string,
  at: { scope: string; name: string },
  req: CreateVariableRequest,
) {
  const ref = secretRefOf(at.scope, at.name);
  if (at.scope === VARIABLE_SECRET_SCOPE) {
    throw refuse(
      'VARIABLE_NAMED_SECRET',
      `\`${VARIABLE_SECRET_SCOPE}\` holds the values of keyed variables, so ${ref} is no name a secret takes: send an environment variable name as key, or store this secret under another scope. Nothing was written.`,
      '/key',
    );
  }
  if (at.scope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    throw refuse(
      'VARIABLE_NAMED_SECRET',
      `${ref} holds the owner's credential a support room acts in a product with, which is written only at PUT /api/projects/${projectId}/support/owner-credentials/<support-api binding id>. Nothing was written.`,
      '/key',
    );
  }
  const wrong = !req.secret
    ? '/secret'
    : req.environment !== null
      ? '/environment'
      : req.protected
        ? '/protected'
        : null;
  if (wrong) {
    throw refuse(
      'VARIABLE_NAMED_SECRET',
      `${ref} is a named secret: it is secret, on every environment and unprotected; send ${namedSecretWriteDoor(projectId, ref)}. Nothing was written.`,
      wrong,
    );
  }
}

/** `POST …/variables` with a `secret://<scope>/<name>` key: a new named secret (ISS-2411 c1). */
export async function createNamedSecret(
  caller: NamedCaller,
  projectId: string,
  at: { scope: string; name: string },
  req: CreateVariableRequest,
  issueId: string | null,
  variablesRule: () => Promise<void>,
): Promise<ReturnType<typeof view> & NamedSecretSaid> {
  refuseNewShape(projectId, at, req);
  const ref = secretRefOf(at.scope, at.name);
  const held = await namedSecretRow(projectId, at.scope, at.name);
  if (held) {
    throw refuse(
      'VARIABLE_EXISTS',
      `this project already holds ${ref} (variable ${held.id}); change its value with ${namedSecretWriteDoor(projectId, ref, held.id)}. Nothing was written.`,
      '/key',
    );
  }
  const lane = await requireNamedWriter(caller, projectId, at);
  await variablesRule();
  const said = writtenOrThrow(
    await writeSecret({
      projectId,
      ...at,
      value: req.value,
      actor: { id: caller.userId, tokenId: caller.tokenId, agency: caller.agency },
      detail: viaOf(lane, issueId),
    }),
  );
  const row = (await namedSecretRow(projectId, at.scope, at.name)) as VariableRow;
  await noteOnIssue(db, caller, issueId, 'added', row, row.fingerprint);
  return { ...view(row, null), ...said };
}

/** A named secret leaves only where no testing profile names it, and never the owner's credential. */
export async function refuseNamedSecretRemoval(row: VariableRow): Promise<void> {
  if (row.secretScope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    throw refuse('VARIABLE_NAMED_SECRET', ownerDoor(row, 'removed'));
  }
  const ref = secretRefOf(row.secretScope, row.secretName);
  const inUse = await secretInUseRefusals(row.projectId, ref);
  if (inUse.length > 0) throw new RefusalError(inUse, 'VARIABLE_REFUSED');
}
