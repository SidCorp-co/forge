// One stored entry as the variables list and its writes answer it (REQ-80 BC-1).

import type { VariableView } from '@forge/contracts/variables';
import { namedSecretRefOf, type VariableRow } from './variables-store.js';

export function view(row: VariableRow, value: string | null): VariableView {
  return {
    id: row.id,
    key: row.key,
    ref: namedSecretRefOf(row),
    environment: row.environment,
    secret: row.secret,
    protected: row.protected,
    fingerprint: row.fingerprint,
    version: row.version,
    value,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
  };
}
