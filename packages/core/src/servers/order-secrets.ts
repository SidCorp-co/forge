// A `set_env` order may name a project's named secret by `secret://<scope>/<name>` (ISS-2321 c12):
// the order row and its history keep the reference, the project must hold the secret when the order
// is placed, the value is handed to the machine's agent beside the claim (never in the signed order),
// and whatever the machine reports back is cut of it before it is kept.

import { isServerProjectSecret } from '@forge/contracts/servers';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import {
  machineRefsMissing,
  machineValues,
  recordMachineDelivery,
} from '../project-config/index.js';

const FILTERED = '[FILTERED]';

/** The project secrets a `set_env` order's env values name, once each. */
export function orderSecretRefs(action: string, params: unknown): string[] {
  if (action !== 'set_env' || params === null || typeof params !== 'object') return [];
  const envOf = (params as { env?: unknown }).env;
  if (envOf === null || typeof envOf !== 'object' || Array.isArray(envOf)) return [];
  const refs = Object.values(envOf).filter(
    (v): v is string => typeof v === 'string' && isServerProjectSecret(v),
  );
  return [...new Set(refs)];
}

const unknownRefusal = (refs: readonly string[], projectId: string, why: string): Refusal => ({
  code: 'SERVER_COMMAND_SECRET_UNKNOWN',
  path: '/params/env',
  detail: `${refs.join(', ')}: ${why}. A set_env value secret://<scope>/<name> names a secret this project holds, which a person writes at PUT /api/projects/${projectId}/variables/secrets/<scope>/<name> (a set_env order never carries the value itself); a secret the machine already holds is named secret://<name>. Nothing was ordered.`,
});

/** Refuses an order naming a project secret this project does not hold. */
export async function orderSecretFault(
  projectId: string,
  action: string,
  params: unknown,
): Promise<Refusal | null> {
  const refs = orderSecretRefs(action, params);
  if (refs.length === 0) return null;
  const missing = await machineRefsMissing(projectId, refs);
  return missing.length > 0
    ? unknownRefusal(missing, projectId, 'this project holds no such named secret')
    : null;
}

type HandOver =
  | { ok: false; refusal: Refusal }
  | {
      ok: true;
      /** Once claimed: the values beside the claim, each audited as delivered before it leaves. */
      delivered: (server: string) => Promise<{ values?: Record<string, string> }>;
    };

/**
 * The project secrets an approved order names, read before it is claimed (ISS-2321 c12): one gone
 * since the order rejects the order, by name. The values ride beside the signed order, for the agent
 * to put in place of their references; the signed order keeps the references.
 */
export async function claimHandOver(
  row: { id: string; projectId: string; action: string; params: unknown },
  now: Date,
): Promise<HandOver> {
  const refs = orderSecretRefs(row.action, row.params);
  if (refs.length === 0) return { ok: true, delivered: async () => ({}) };
  const read = await machineValues(row.projectId, refs);
  if (!read.ok) {
    const refusal = unknownRefusal(read.refs, row.projectId, read.why);
    await db
      .update(serverCommands)
      .set({ state: 'rejected', result: `${refusal.code}: ${refusal.detail}`, finishedAt: now })
      .where(and(eq(serverCommands.id, row.id), eq(serverCommands.state, 'approved')));
    return { ok: false, refusal };
  }
  return {
    ok: true,
    delivered: async (server) => {
      await recordMachineDelivery(row.projectId, refs, { command: row.id, server });
      return { values: read.values };
    },
  };
}

function cut<T>(value: T, secrets: readonly string[]): T {
  if (typeof value === 'string') {
    return secrets.reduce((s, v) => s.split(v).join(FILTERED), value as string) as T;
  }
  if (Array.isArray(value)) return value.map((v) => cut(v, secrets)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cut(v, secrets)])) as T;
  }
  return value;
}

/** A machine's report with every project value its order was handed cut out, before anything keeps it. */
export async function cutHandedValues<R>(
  projectId: string,
  action: string,
  params: unknown,
  report: R,
): Promise<R> {
  const refs = orderSecretRefs(action, params);
  if (refs.length === 0) return report;
  const read = await machineValues(projectId, refs);
  const secrets = read.ok ? Object.values(read.values).filter((v) => v.length > 0) : [];
  return secrets.length > 0 ? cut(report, secrets) : report;
}
