// A set_env order's project secret, read when the machine's agent claims it and audited as `delivered` (ISS-2321 c12).

import { parseSecretRef } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import { db } from '../db/client.js';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { decryptSecret, isVaultConfigured } from '../integrations/index.js';
import { insertEvents, namedSecretRow, valuesOf } from './variables-store.js';

function namedRefOf(ref: string): { scope: string; name: string } | null {
  const parsed = parseSecretRef(ref);
  if (!parsed) return null;
  if (parsed.scope === VARIABLE_SECRET_SCOPE || parsed.scope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    return null;
  }
  return parsed;
}

export async function machineRefsMissing(
  projectId: string,
  refs: readonly string[],
): Promise<string[]> {
  const missing: string[] = [];
  for (const ref of refs) {
    const named = namedRefOf(ref);
    if (!named || !(await namedSecretRow(projectId, named.scope, named.name))) missing.push(ref);
  }
  return missing;
}

export type MachineValues =
  | { ok: true; values: Record<string, string> }
  | { ok: false; refs: string[]; why: string };

async function heldRows(projectId: string, refs: readonly string[]) {
  const rows = [];
  for (const ref of refs) {
    const named = namedRefOf(ref);
    const row = named ? await namedSecretRow(projectId, named.scope, named.name) : null;
    rows.push({ ref, row });
  }
  return rows;
}

export async function machineValues(
  projectId: string,
  refs: readonly string[],
): Promise<MachineValues> {
  if (refs.length === 0) return { ok: true, values: {} };
  if (!isVaultConfigured()) {
    return { ok: false, refs: [...refs], why: 'INTEGRATION_MASTER_KEY is not set on this core' };
  }
  const values: Record<string, string> = {};
  for (const { ref, row } of await heldRows(projectId, refs)) {
    if (!row) return { ok: false, refs: [ref], why: 'the project holds no such named secret' };
    const enc = (await valuesOf(projectId, [row.secretName], db, row.secretScope)).get(
      row.secretName,
    );
    try {
      if (!enc) throw new Error('no stored value');
      values[ref] = decryptSecret(enc);
    } catch {
      return {
        ok: false,
        refs: [ref],
        why: "its stored value does not decrypt under this core's key",
      };
    }
  }
  return { ok: true, values };
}

export async function recordMachineDelivery(
  projectId: string,
  refs: readonly string[],
  claim: { command: string; server: string },
): Promise<void> {
  const rows = (await heldRows(projectId, refs)).flatMap(({ ref, row }) =>
    row ? [{ ref, row }] : [],
  );
  await insertEvents(
    db,
    rows.map(({ ref, row }) => ({
      projectId,
      variableId: row.id,
      act: 'delivered' as const,
      key: ref,
      environment: null,
      actorId: null,
      actorTokenId: null,
      agency: 'agent' as const,
      newFingerprint: row.fingerprint,
      detail: { machine: { command: claim.command, server: claim.server } },
    })),
  );
}
