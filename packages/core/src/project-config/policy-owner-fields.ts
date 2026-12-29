// Policy fields an owner sets for the project's agents, never an agent for itself (FB-1749).

import type { VariableType } from '@forge/contracts/variables';
import { actorFor, actsAsMaster, isMasterCredential } from '../permissions/index.js';
import type { ApiRefusal } from './documents.js';
import { readGateProfile } from './gates.js';
import type { PolicyDocument } from './policy-schema.js';
import { readPolicy } from './service.js';
import { type Caller, requireWriter } from './variables-service.js';

export const MASTER_WRITES_SECRETS = 'policy.variables.masterWritesSecrets';

export async function writerOfSecret(
  caller: Caller,
  type: VariableType,
  environment: string | null,
): Promise<typeof MASTER_WRITES_SECRETS | null> {
  const by = await masterSecretByPolicy(caller, type);
  if (!by) await requireWriter(caller, 'adding a variable', { environment });
  return by;
}

async function masterSecretByPolicy(
  caller: Caller,
  type: VariableType,
): Promise<typeof MASTER_WRITES_SECRETS | null> {
  const projectId = caller.access.projectId;
  if (type !== 'secret' || caller.agency !== 'agent') return null;
  if (!isMasterCredential(caller.access, 'agent')) return null;
  const profile = await readGateProfile(projectId);
  if (!actsAsMaster(caller.access, { agency: 'agent', profile })) return null;
  const policy = (await readPolicy(projectId))?.document;
  return policy?.variables?.masterWritesSecrets ? MASTER_WRITES_SECRETS : null;
}

export async function ownerFieldRefusals(
  projectId: string,
  userId: string,
  raw: unknown,
): Promise<ApiRefusal[]> {
  if (actorFor(userId).agency !== 'agent') return [];
  const held = (await readPolicy(projectId))?.document;
  const next = (raw && typeof raw === 'object' ? raw : {}) as Partial<PolicyDocument>;
  const same = JSON.stringify(held?.variables ?? null) === JSON.stringify(next.variables ?? null);
  if (same) return [];
  return [
    {
      code: 'POLICY_FIELD_OWNER_SET',
      path: '/variables',
      detail:
        'variables.masterWritesSecrets is set by a person who administers this project, never by an agent for itself; leave `variables` as read and ask the project owner. Nothing was written.',
    },
  ];
}
