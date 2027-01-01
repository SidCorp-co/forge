// A set_env order, or an add_service's config file, may name a project secret (`secret://<scope>/<name>`); its value rides beside the claim, never in the order or its report (ISS-2321 c12, REQ-152 BC-8).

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
import { composeServiceRefs } from './compose-service.js';

const FILTERED = '[FILTERED]';

export function orderSecretRefs(action: string, params: unknown): string[] {
  if (params === null || typeof params !== 'object') return [];
  if (action === 'add_service') {
    return [...new Set(composeServiceRefs(params as Record<string, unknown>))];
  }
  if (action !== 'set_env') return [];
  const envOf = (params as { env?: unknown }).env;
  if (envOf === null || typeof envOf !== 'object' || Array.isArray(envOf)) return [];
  const refs = Object.values(envOf).filter(
    (v): v is string => typeof v === 'string' && isServerProjectSecret(v),
  );
  return [...new Set(refs)];
}

const unknownRefusal = (
  refs: readonly string[],
  projectId: string,
  why: string,
  action: string,
): Refusal => ({
  code: 'SERVER_COMMAND_SECRET_UNKNOWN',
  path: action === 'add_service' ? '/params/files' : '/params/env',
  detail: `${refs.join(', ')}: ${why}. ${action === 'add_service' ? 'A config file, env value or basic-auth password' : 'A set_env value'} names secret://<scope>/<name>, a secret this project holds, which a project admin writes, person or agent, at POST /api/projects/${projectId}/variables {"key":"secret://<scope>/<name>","value":…,"environment":null,"secret":true,"protected":false} (an order never carries the value itself)${action === 'add_service' ? '' : '; a secret the machine already holds is named secret://<name>'}. Nothing was ordered.`,
});

export async function orderSecretFault(
  projectId: string,
  action: string,
  params: unknown,
): Promise<Refusal | null> {
  const refs = orderSecretRefs(action, params);
  if (refs.length === 0) return null;
  const missing = await machineRefsMissing(projectId, refs);
  return missing.length > 0
    ? unknownRefusal(missing, projectId, 'this project holds no such named secret', action)
    : null;
}

type HandOver =
  | { ok: false; refusal: Refusal }
  | {
      ok: true;
      delivered: (server: string) => Promise<{ values?: Record<string, string> }>;
    };

export async function claimHandOver(
  row: { id: string; projectId: string; action: string; params: unknown },
  now: Date,
): Promise<HandOver> {
  const refs = orderSecretRefs(row.action, row.params);
  if (refs.length === 0) return { ok: true, delivered: async () => ({}) };
  const read = await machineValues(row.projectId, refs);
  if (!read.ok) {
    const refusal = unknownRefusal(read.refs, row.projectId, read.why, row.action);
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
