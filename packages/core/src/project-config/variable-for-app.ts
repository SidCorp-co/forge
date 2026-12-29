// ISS-1547, ISS-2359 c5: a variable or a secret:// ref read server-side for an app, never logged.

import { parseSecretRef } from '@forge/contracts/project-config';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projectVariables } from '../db/schema-project-variables.js';
import { decrypted, heldValue, requireVault } from './variables-service.js';
import { listVariables, namedSecretRefOf, valuesOf } from './variables-store.js';

export type VariableForApp =
  | { ok: true; value: string; fingerprint: string; environment: string | null }
  | { ok: false; reason: 'unknown'; held: string[] }
  | { ok: false; reason: 'environment'; held: (string | null)[] };

export async function readVariableForApp(input: {
  projectId: string;
  key: string;
  environment: string | null;
}): Promise<VariableForApp> {
  if (parseSecretRef(input.key)) return readNamedSecretForApp(input.projectId, input.key);
  const all = await listVariables(input.projectId);
  const sameKey = all.filter((v) => v.key === input.key);
  const chosen =
    sameKey.find((v) => v.environment !== null && v.environment === input.environment) ??
    sameKey.find((v) => v.environment === null);
  if (!chosen) {
    if (sameKey.length > 0)
      return { ok: false, reason: 'environment', held: sameKey.map((v) => v.environment) };
    return { ok: false, reason: 'unknown', held: [...new Set(all.map((v) => v.key))].sort() };
  }
  requireVault();
  const stored = await valuesOf(input.projectId, [chosen.secretName], db);
  return {
    ok: true,
    value: decrypted(chosen, stored.get(chosen.secretName)),
    fingerprint: chosen.fingerprint,
    environment: chosen.environment,
  };
}

async function readNamedSecretForApp(projectId: string, ref: string): Promise<VariableForApp> {
  const [row] = await db
    .select()
    .from(projectVariables)
    .where(and(eq(projectVariables.projectId, projectId), eq(projectVariables.key, ref)));
  if (!row || namedSecretRefOf(row) === null) {
    const all = await db
      .select({ key: projectVariables.key, secretScope: projectVariables.secretScope })
      .from(projectVariables)
      .where(eq(projectVariables.projectId, projectId));
    const held = all.filter((r) => namedSecretRefOf(r) !== null).map((r) => r.key);
    return { ok: false, reason: 'unknown', held: held.sort() };
  }
  requireVault();
  return {
    ok: true,
    value: await heldValue(row),
    fingerprint: row.fingerprint,
    environment: row.environment,
  };
}
