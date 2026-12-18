// ISS-1547 — a protected project variable reaches an application's environment without the value
// passing through the agent: the Coolify env door asks for the variable by key and core reads it
// here, server-side. The answer carries the stored fingerprint beside the value, and the value goes
// only to the caller in this process; no log, audit row or refusal built here names it.

import { db } from '../db/client.js';
import { decrypted, requireVault } from './variables-service.js';
import { listVariables, valuesOf } from './variables-store.js';

export type VariableForApp =
  | { ok: true; value: string; fingerprint: string; environment: string | null }
  /** The project holds no variable of this key at all. */
  | { ok: false; reason: 'unknown'; held: string[] }
  /** It holds the key, only at environments other than the one asked: those are named. */
  | { ok: false; reason: 'environment'; held: (string | null)[] };

/**
 * The variable `key` as it reaches `environment`: the one scoped to that environment, else the one
 * scoped to every environment. A protected variable is read whatever its flag: the caller holds
 * the permission to deliver to the application, and the value leaves only toward it.
 */
export async function readVariableForApp(input: {
  projectId: string;
  key: string;
  environment: string | null;
}): Promise<VariableForApp> {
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
