// A server order's door to the project's own sensitive values (ISS-2321 c12, REQ-146 BC-3): a
// `set_env` order names a named project secret by `secret://<scope>/<name>`, and the value is read
// here when the machine's agent claims the order, never before. Each value handed out is one row of
// the project's credential audit (`project_variable_events`, act `delivered`), committed before it
// leaves and never holding it; the order row, its history and its report keep the reference only.

import { parseSecretRef } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import { db } from '../db/client.js';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { decryptSecret, isVaultConfigured } from '../integrations/index.js';
import { insertEvents, namedSecretRow, valuesOf } from './variables-store.js';

/** A ref the order door takes as a project value: a named secret's, never the variables' own store or the owner's credential. */
function namedRefOf(ref: string): { scope: string; name: string } | null {
  const parsed = parseSecretRef(ref);
  if (!parsed) return null;
  if (parsed.scope === VARIABLE_SECRET_SCOPE || parsed.scope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    return null;
  }
  return parsed;
}

/** The refs among `refs` this project holds no named secret for: an order naming one is refused. */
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

/** The value of each ref, read for the machine's agent claiming an order or to cut from its report. */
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

/** One `delivered` row per value handed to the machine's agent claiming `command` on `server`. */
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
