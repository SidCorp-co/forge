import { z } from 'zod';
import { bindingRoles } from '../db/release-axes.js';
import { badRequest } from '../middleware/route-errors.js';
import { AGENT_ACCESS_VALUES } from './agent-access.js';
import { retiredStagesField } from './binding-shape.js';
import { getIntegration, providerNames } from './registry.js';
import { mergeRotatedSecrets } from './rotation.js';
import { assertVaultConfigured } from './route-helpers.js';
import type { IntegrationDeclaration } from './types.js';

/** The sentence a caller gets for a provider this deployment does not declare. */
function undeclaredProviderMessage(provider: string): string {
  return `\`${provider}\` is not an integration this deployment declares. Declared providers: ${providerNames().join(', ')}.`;
}

/**
 * The declaration for a caller-supplied provider string, or a `ctx` issue naming what was rejected.
 *
 * Returns `null` on refusal so the caller can stop rather than validate against a guessed shape.
 */
function declarationOrIssue(provider: string, ctx: z.RefinementCtx): IntegrationDeclaration | null {
  const decl = getIntegration(provider);
  if (decl) return decl;
  ctx.addIssue({
    code: 'custom',
    path: ['provider'],
    message: undeclaredProviderMessage(provider),
  });
  return null;
}

/** Validate one half of a body against a provider-declared schema, reporting under its own key. */
function parseInto(
  schema: z.ZodTypeAny,
  value: unknown,
  key: 'config' | 'secrets',
  ctx: z.RefinementCtx,
): Record<string, unknown> | undefined {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return parsed.data as Record<string, unknown>;
  for (const issue of parsed.error.issues) {
    ctx.addIssue({ ...issue, path: [key, ...issue.path] });
  }
  return undefined;
}

const agentAccessField = z.enum(AGENT_ACCESS_VALUES).optional();

/**
 * Split a validated provider config into its connection-tier and binding-tier halves, reading the
 * binding-tier key list off the provider's own declaration. A provider with no binding-tier keys
 * passes through untouched.
 */
export function splitProviderConfig(
  provider: string,
  config: Record<string, unknown>,
): { connection: Record<string, unknown>; binding: Record<string, unknown> } {
  const bindingKeys = getIntegration(provider)?.schemas.bindingConfigKeys;
  if (!bindingKeys || bindingKeys.length === 0) return { connection: config, binding: {} };
  const connection: Record<string, unknown> = { ...config };
  const binding: Record<string, unknown> = {};
  for (const key of bindingKeys) {
    if (key in connection) {
      binding[key] = connection[key];
      delete connection[key];
    }
  }
  return { connection, binding };
}

const updateShape = {
  config: z.record(z.string(), z.unknown()).optional(),
  stages: retiredStagesField,
  secrets: z.record(z.string(), z.unknown()).optional(),
  active: z.boolean().optional(),
  instructions: z.string().max(4000).nullable().optional(),
  agentAccess: agentAccessField,
};

export const updateSchema = z.strictObject(updateShape, {
  error: (iss) =>
    iss.code === 'unrecognized_keys'
      ? `an integration PATCH takes no ${iss.keys.map((k) => `\`${k}\``).join(', ')}; it takes ${Object.keys(updateShape).join(', ')}${iss.keys.includes('bindingConfig') ? '; a binding is written with PUT /api/projects/:projectId/bindings/:bindingId' : ''}`
      : undefined,
});

/**
 * One project a connection is bound into, as `POST /integration-connections` and
 * `POST /integration-connections/:id/bindings` take it: the binding-v1 document's fields the call
 * does not fill itself. The document's `id`, `connection` and revision are the call's to choose.
 */
export const bindingItemSchema = z.strictObject({
  projectId: z.uuid(),
  role: z.enum(bindingRoles),
  /** A binding-v1 target, `provider` included, exactly as the document takes it. */
  target: z.record(z.string(), z.unknown()),
  agentAccess: z.enum(AGENT_ACCESS_VALUES).optional(),
  instructions: z.string().min(1).max(4000).optional(),
});

export type BindingItem = z.infer<typeof bindingItemSchema>;

export const bindingItemsSchema = z.array(bindingItemSchema).min(1).max(50);

/**
 * Body for `POST /integration-connections`: the owner-scoped connection and, in the same call, the
 * projects it is bound into. One refusal among `bindings` writes nothing, the connection included.
 */
const connectionCreateShape = {
  provider: z.string().min(1).max(60),
  displayName: z.string().min(1).max(200).optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  secrets: z.record(z.string(), z.unknown()).default({}),
  orgId: z.uuid().optional(),
  bindings: bindingItemsSchema.optional(),
};

export const connectionCreateSchema = z
  .strictObject(connectionCreateShape, {
    error: (iss) =>
      iss.code === 'unrecognized_keys'
        ? `a connection create takes no ${iss.keys.map((k) => `\`${k}\``).join(', ')}; it takes ${Object.keys(connectionCreateShape).join(', ')}${iss.keys.includes('bindingConfig') ? '; a binding is sent in `bindings` here, or written with PUT /api/projects/:projectId/bindings/:bindingId' : ''}`
        : undefined,
  })
  .transform((value, ctx) => {
    const decl = declarationOrIssue(value.provider, ctx);
    if (!decl) return z.NEVER;
    const config = parseInto(decl.schemas.connectionConfig, value.config, 'config', ctx);
    const secrets = parseInto(decl.schemas.secrets, value.secrets, 'secrets', ctx);
    if (config === undefined || secrets === undefined) return z.NEVER;
    return { ...value, provider: decl.provider, config, secrets };
  });

const connectionUpdateShape = {
  displayName: z.string().min(1).max(200).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secrets: z.record(z.string(), z.unknown()).optional(),
  active: z.boolean().optional(),
};

/** A connection PATCH refuses a key it does not take, naming it and the ones it does: a misspelled
 *  `secrets` answered 200 and vanished (ISS-938). */
export const connectionUpdateSchema = z.strictObject(connectionUpdateShape, {
  error: (iss) =>
    iss.code === 'unrecognized_keys'
      ? `a connection PATCH takes no ${iss.keys.map((k) => `\`${k}\``).join(', ')}; it takes ${Object.keys(connectionUpdateShape).join(', ')}`
      : undefined,
});

export function configSchemaForProvider(provider: string): z.ZodTypeAny {
  const decl = getIntegration(provider);
  if (!decl) throw badRequest(undeclaredProviderMessage(provider));
  return decl.schemas.patchConfig;
}

/** An OWNER-SCOPED connection PATCH: the provider's own partial, not its create schema — coolify
 *  splits its required `targets` to the binding tier, so no coolify connection took one (ISS-1275). */
export function connectionConfigSchemaForProvider(provider: string): z.ZodTypeAny {
  const decl = getIntegration(provider);
  if (!decl) throw badRequest(undeclaredProviderMessage(provider));
  return decl.schemas.connectionPatchConfig;
}

export async function applySecretsPatch(opts: {
  provider: string;
  rawSecrets: Record<string, unknown>;
  secretsEnc: Buffer | null;
  vaultGuardTiming: 'before-parse' | 'on-secret-input';
}): Promise<Record<string, unknown> | undefined> {
  const decl = getIntegration(opts.provider);
  const primaryField = decl?.schemas.primaryCredentialField;
  if (!decl || !primaryField) return undefined;
  if (opts.vaultGuardTiming === 'before-parse') assertVaultConfigured();
  const parsedSecrets = decl.schemas.patchSecrets.safeParse(opts.rawSecrets);
  if (!parsedSecrets.success) throw badRequest(parsedSecrets.error);
  const incoming = parsedSecrets.data as Record<string, unknown>;
  // A field a rotation does not touch is writable on its own only where the provider DECLARES it
  // so. Rocket.Chat's bot `userId` is the only one today. Treating every non-primary field as
  // independently writable would make a github PATCH naming `appId` alone look like a credential
  // edit, which it is not: that App's three fields arrive together or not at all.
  const independent = decl.schemas.independentSecretFields;
  const secondaryFields = Object.keys(incoming).filter(
    (k) => k !== primaryField && independent.includes(k),
  );
  const hasSecretInput = typeof incoming[primaryField] === 'string' || secondaryFields.length > 0;
  if (!hasSecretInput) return undefined;
  if (opts.vaultGuardTiming === 'on-secret-input') assertVaultConfigured();
  const currentSecrets = opts.secretsEnc
    ? (await import('./vault.js')).decryptJson<Record<string, unknown>>(opts.secretsEnc)
    : null;
  const merged = mergeRotatedSecrets(decl, currentSecrets, incoming);
  if (merged) {
    for (const field of secondaryFields) merged[field] = incoming[field];
    return merged;
  }
  // No new primary credential — allow updating a secondary field alone.
  if (secondaryFields.length === 0) return undefined;
  const next = { ...(currentSecrets ?? {}) };
  for (const field of secondaryFields) next[field] = incoming[field];
  return next;
}
