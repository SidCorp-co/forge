// The shared org secrets a project declares, as the project's variable doors see them (REQ-155):
// listed beside its own values, always masked, and written by no project door.

import type { VariableRefusalCode, VariableView } from '@forge/contracts/variables';
import type { Tx } from '../db/client.js';
import { refuser } from '../lib/refusal.js';
import {
  type DeclaredSharedSecret,
  declaredSharedById,
  declaredSharedSecrets,
} from './org-secrets-store.js';

const refuse = refuser<VariableRefusalCode>('VARIABLE_REFUSED');

function viewOf(s: DeclaredSharedSecret): VariableView {
  const ref = `${s.scope}/${s.name}`;
  return {
    id: s.declarationId,
    key: `secret://${ref}`,
    ref,
    sensitive: true,
    shared: true,
    environment: null,
    type: 'secret',
    protected: false,
    fingerprint: s.fingerprint,
    version: s.version,
    value: null,
    updatedAt: s.updatedAt.toISOString(),
    updatedBy: s.updatedBy,
  };
}

export const sharedSecretViews = async (projectId: string): Promise<VariableView[]> =>
  (await declaredSharedSecrets(projectId)).map(viewOf);

/** A project write naming a shared secret's id is refused by name; any other id passes. */
export async function refuseSharedSecretWrite(
  projectId: string,
  id: string,
  tx: Tx,
): Promise<void> {
  const shared = await declaredSharedById(projectId, id, tx);
  if (!shared) return;
  const ref = `${shared.scope}/${shared.name}`;
  throw refuse(
    'VARIABLE_SHARED_SECRET',
    `secret://${ref} is a shared secret of the organization: an org admin changes it at PUT /api/orgs/${shared.orgId}/secrets/${ref}, and this project removes its declaration at DELETE /api/projects/${projectId}/org-secrets/${ref}. Nothing was written.`,
  );
}
