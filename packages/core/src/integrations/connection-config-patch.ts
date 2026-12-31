import type { z } from 'zod';
import { connectionConfigSchemaForProvider } from './provider-schemas.js';
import { getAdapter } from './registry.js';
import { withdrawNulls } from './release-channel-schema.js';
import { decryptConnectionSecrets, type IntegrationConnectionRow } from './store.js';

export type ConnectionConfigPatch =
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; invalid: z.ZodError }
  | { ok: false; unfit: { code: string; path: string; detail: string }[] };

/**
 * A connection's config after a patch of its non-secret fields, checked as the connection's own
 * door checks it: the provider's patch schema, then its `verifyConnection` over the merged config
 * and the secrets it holds (or the ones the same write sets). The PATCH route and the owner's act
 * from a room (`support/owner-connection-act.ts`) both write through this, so neither can set what
 * the other would refuse. A key sent as null is removed, as the binding PATCH does (ISS-1127).
 */
export function patchedConnectionConfig(
  existing: IntegrationConnectionRow,
  raw: unknown,
  secrets?: Record<string, unknown>,
): ConnectionConfigPatch {
  const parsed = connectionConfigSchemaForProvider(existing.provider).safeParse(raw);
  if (!parsed.success) return { ok: false, invalid: parsed.error };
  const config = withdrawNulls({
    ...((existing.config ?? {}) as object),
    ...(parsed.data as Record<string, unknown>),
  });
  const unfit = getAdapter(existing.provider)?.verifyConnection?.({
    config,
    secrets: secrets ?? decryptConnectionSecrets(existing),
  });
  return unfit?.length ? { ok: false, unfit } : { ok: true, config };
}
