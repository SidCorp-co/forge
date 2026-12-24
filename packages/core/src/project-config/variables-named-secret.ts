// A named secret (`secret://<scope>/<name>`) is a sensitive row of the variables store with a shape
// of its own: type secret, every environment, unprotected, a value and nothing else (ISS-2143). Its
// changes and removals are judged here, so the variables door holds what the secrets door held: the
// sign-in a testing profile makes with a new value (ISS-937), the refusal while a profile names it
// (ISS-847), and the owner's credential for a product kept at its own door (ISS-1013).

import { secretRefOf } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import type { UpdateVariableRequest, VariableRefusalCode } from '@forge/contracts/variables';
import { RefusalError, refuser } from '../lib/refusal.js';
import { writeSecret } from './secret-write.js';
import { secretInUseRefusals } from './service.js';
import type { VariableRow } from './variables-store.js';

const refuse = refuser<VariableRefusalCode>('VARIABLE_REFUSED');

const ownerDoor = (row: VariableRow, act: 'written' | 'removed') =>
  `${row.key} holds the owner's credential a support room acts in a product with, which is ${act} only at ${act === 'written' ? 'PUT' : 'DELETE'} /api/projects/${row.projectId}/support/owner-credentials/<support-api binding id>. Nothing was changed.`;

/** A change to a named secret is a new value; anything else is refused by name before it is tried. */
function refuseShape(row: VariableRow, req: UpdateVariableRequest): void {
  if (row.secretScope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    throw refuse('VARIABLE_NAMED_SECRET', ownerDoor(row, 'written'));
  }
  if (
    (req.type !== undefined && req.type !== 'secret') ||
    (req.protected !== undefined && req.protected !== false)
  ) {
    throw refuse(
      'VARIABLE_NAMED_SECRET',
      `${row.key} is a project secret: it stays type secret, on every environment and unprotected, so only its value changes; send { baseVersion, value }. Nothing was changed.`,
      req.type !== undefined ? '/type' : '/protected',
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

/**
 * The new value of a named secret, tried at the environment of each testing profile naming it and
 * stored with its check in the write's audit row (`writeSecret`); a value no environment signs in
 * with is refused by name and the one held stays.
 */
export async function writeNamedSecret(
  caller: { userId: string; tokenId: string | null; agency: 'human' | 'agent' },
  row: VariableRow,
  req: UpdateVariableRequest,
  issueId: string | null,
): Promise<void> {
  refuseShape(row, req);
  const outcome = await writeSecret({
    projectId: row.projectId,
    scope: row.secretScope,
    name: row.secretName,
    value: req.value as string,
    actor: { id: caller.userId, tokenId: caller.tokenId, agency: caller.agency },
    detail: { via: 'variables', ...(issueId ? { issue: issueId } : {}) },
  });
  if (outcome.ok) return;
  if ('refusals' in outcome) throw new RefusalError(outcome.refusals, 'VARIABLE_REFUSED');
  throw refuse(
    'VARIABLE_VAULT_NOT_CONFIGURED',
    'INTEGRATION_MASTER_KEY is not set on this core, so no variable value can be encrypted or read; nothing was written.',
  );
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
