// The secret values Forge handed a run of a project, by the name a mask shows in their place
// (ISS-2356). Every door that hands a run a value records a `delivered` variable event naming it
// (testing secrets, acting secrets, the variables a run reads); that record outlives a restart, so
// the values are read again from the vault as it holds them now. A box act's record, feed and a
// run's report are masked against them before they are stored or shown.

import { parseSecretRef } from '@forge/contracts/project-config';
import { MASKED_VARIABLE_TYPES, parseVariableRef } from '@forge/contracts/variables';
import { SCRUB_MIN_SECRET_LENGTH, scrubSecretsDeep } from '@forge/observability';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projectVariableEvents } from '../db/schema-project-variables.js';
import { decryptSecret, isVaultConfigured } from '../integrations/index.js';
import { declaredSharedByName } from './org-secrets-store.js';
import { drizzleConfigStore } from './store.js';
import { decryptedValues } from './testing-secret-values.js';
import { listVariables, valuesOf } from './variables-store.js';

/** One value a run was handed, and the name its mask shows (`test/stg-employee`, a variable's key). */
export interface HandedSecret {
  name: string;
  value: string;
}

function decrypted(enc: Buffer | undefined): string | null {
  if (!enc) return null;
  try {
    return decryptSecret(enc);
  } catch {
    return null;
  }
}

/**
 * The value, and each credential part of a JSON value (`password`, `token`, as the secret scrubber
 * names a credential key), since a run types the part, never the whole document.
 */
function partsOf(name: string, value: string): HandedSecret[] {
  const out: HandedSecret[] = [{ name, value }];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== 'object') return out;
  const filtered = scrubSecretsDeep(parsed);
  const walk = (raw: unknown, kept: unknown) => {
    if (typeof raw === 'string') {
      if (kept !== raw) out.push({ name, value: raw });
      return;
    }
    if (!raw || typeof raw !== 'object' || !kept || typeof kept !== 'object') return;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      walk(v, (kept as Record<string, unknown>)[k]);
    }
  };
  walk(parsed, filtered);
  return out;
}

/** Every value a run of `projectId` was handed, each at least as long as the scrubber replaces. */
export async function handedSecretsOfProject(projectId: string): Promise<HandedSecret[]> {
  if (!isVaultConfigured()) return [];
  const delivered = await db
    .selectDistinct({
      key: projectVariableEvents.key,
      environment: projectVariableEvents.environment,
      variableId: projectVariableEvents.variableId,
    })
    .from(projectVariableEvents)
    .where(
      and(
        eq(projectVariableEvents.projectId, projectId),
        eq(projectVariableEvents.act, 'delivered'),
      ),
    );
  if (delivered.length === 0) return [];
  const found: HandedSecret[] = [];
  const refs = [...new Set(delivered.map((d) => d.key).filter((k) => parseSecretRef(k)))];
  const stored = await drizzleConfigStore.secretValues(projectId, refs);
  for (const ref of refs) {
    const named = parseSecretRef(ref);
    const shared = stored.has(ref)
      ? null
      : named && (await declaredSharedByName(projectId, named.scope, named.name));
    const value = decrypted(stored.get(ref) ?? shared?.valueEnc);
    if (value !== null) found.push(...partsOf(ref.replace('secret://', ''), value));
  }
  for (const d of delivered.filter((x) => parseVariableRef(x.key) !== null)) {
    const read = await decryptedValues(projectId, '', [d.key], d.environment);
    if (read.ok) {
      for (const s of read.secrets) found.push(...partsOf(s.ref.replace('var://', ''), s.value));
    }
  }
  const byId = delivered.filter((d) => d.variableId !== null);
  if (byId.length > 0) {
    const variables = await listVariables(projectId);
    for (const d of byId) {
      const v = variables.find((x) => x.id === d.variableId);
      if (!v || !MASKED_VARIABLE_TYPES.includes(v.type)) continue;
      const value = decrypted((await valuesOf(projectId, [v.secretName])).get(v.secretName));
      if (value !== null) found.push(...partsOf(v.key, value));
    }
  }
  return found.filter((s) => s.value.length >= SCRUB_MIN_SECRET_LENGTH);
}

/** What stands in a stored or shown text for a value a run was handed: its name, never the value. */
export const handedSecretMask = (name: string) => `[secret ${name}]`;

/**
 * `value` with every handed value in any string of it replaced by its mask, longest first so a
 * part never splits a whole; the JSON-escaped form too, for a value quoted inside a JSON text.
 */
export function maskHandedIn<T>(value: T, secrets: readonly HandedSecret[]): T {
  if (secrets.length === 0) return value;
  const ordered = [...secrets].sort((a, b) => b.value.length - a.value.length);
  const text = (s: string) => {
    let out = s;
    for (const { name, value: v } of ordered) {
      const mask = handedSecretMask(name);
      out = out.split(v).join(mask);
      const escaped = JSON.stringify(v).slice(1, -1);
      if (escaped !== v) out = out.split(escaped).join(mask);
    }
    return out;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      return Object.fromEntries(Object.entries(v).map(([k, inner]) => [k, walk(inner)]));
    }
    return v;
  };
  return walk(value) as T;
}

/** `value` masked against every value a run of `projectId` was handed. */
export async function maskHandedSecrets<T>(projectId: string, value: T): Promise<T> {
  return maskHandedIn(value, await handedSecretsOfProject(projectId));
}
