/**
 * ISS-827 — the env door on a Coolify binding: the variable names of an application the project's
 * binding names, and setting or deleting one of them. The binding is the scope, never the token:
 * the token reaches every resource on its Coolify server, and the application acted on is one of
 * the binding's own targets or the act is refused by name (`requireTarget`).
 *
 * A value goes one way, from the caller to Coolify. The client drops values where it parses
 * Coolify's list and drops Coolify's answer body from a failed env call
 * (`integrations/deploy/coolify/client.ts`), every listed value that is set is answered as the mask
 * and an empty one as empty (ISS-938: an unset variable read as set), and the audit row each write
 * leaves names the key and nothing of the value.
 *
 * Authorisation is the caller's: the REST routes declare `deploys.run` on the project.
 */

import { randomUUID } from 'node:crypto';
import {
  buildClient,
  CoolifyApiError,
  type CoolifyConfig,
  type CoolifySecrets,
  type CoolifyTarget,
  coolifyAbilityForRoute,
} from '../integrations/deploy/index.js';
import { buildContextFromBinding, recordDelivery, updateDelivery } from '../integrations/index.js';
import { readVariableForApp, requireAgentTier } from '../project-config/index.js';
import {
  activeCoolifyIntegrations,
  type CoolifyIntegrationRow,
  refuseCoolify,
  runCoolifyDeploy,
} from './coolify-commands.js';
import { requireIntegration, requireTarget } from './coolify-controls.js';

/** What every set value is answered as: the same for every value, so it says nothing of one. */
export const COOLIFY_ENV_MASK = '********';

interface EnvScope {
  projectId: string;
  integrationId?: string | undefined;
  resourceUuid?: string | undefined;
}

interface EnvWriteInput extends EnvScope {
  key: string;
  /** The user acting, recorded on the audit row. */
  actorId: string | null;
  /** Whether the actor is an agent, whose act the project's tier policy bounds (REQ-167); a person's is not. */
  agency?: string | undefined;
  /** Redeploy the application after the write, through the deploy act (`runCoolifyDeploy`). */
  redeploy?: boolean | undefined;
}

interface EnvSetInput extends EnvWriteInput {
  /** A literal value; exactly one of this and `fromVariable`. */
  value?: string | undefined;
  /** A project variable's key or a stored secret's `secret://` ref: core reads it, the caller never does (ISS-1547, ISS-2359). */
  fromVariable?: string | undefined;
  /** Qualifies `fromVariable`; it must be the binding's own environment. */
  environment?: string | undefined;
  /** Another application's variable, read by core and written here unseen (REQ-167). */
  fromApplication?: FromApplication | undefined;
}

/** An application one of the project's Coolify bindings names, and the variable to copy from it. */
export interface FromApplication {
  integrationId?: string | undefined;
  resourceUuid: string;
  key: string;
}

/** Who may grant an agent an act its tier holds back. */
export const COOLIFY_TIER_GRANTORS = 'a project admin who is a person';

async function scoped(input: EnvScope) {
  const row = await requireIntegration(input);
  const target = requireTarget(row, input.resourceUuid);
  const ctx = buildContextFromBinding<CoolifyConfig, CoolifySecrets>(row.pair);
  return { row, target, client: buildClient(ctx) };
}

const where = (row: CoolifyIntegrationRow, target: CoolifyTarget) => ({
  integrationId: row.id,
  resourceUuid: target.resourceUuid,
  targetLabel: target.label,
});

/** The production variables' names of one bound application, every set value masked. */
export async function listCoolifyEnv(input: EnvScope) {
  const { row, target, client } = await scoped(input);
  const keys = await client.listApplicationEnvKeys(target.resourceUuid);
  return {
    ...where(row, target),
    env: keys.map((k) => ({
      key: k.key,
      value: k.empty ? '' : COOLIFY_ENV_MASK,
      isPreview: k.isPreview,
    })),
  };
}

/** The environment names a refusal reads, `every environment` for the unscoped variable. */
const named = (envs: readonly (string | null)[]) =>
  envs.map((e) => (e === null ? 'every environment' : `\`${e}\``)).join(', ');

/**
 * ISS-1547: the one source of the value, a caller's `value` or a project variable's `fromVariable`
 * read here, server-side, at the binding's environment. Exactly one is given; the variable's value
 * is never in the request, the answer or an audit row, which carry its fingerprint.
 */
async function sourceOf(
  input: EnvSetInput,
  row: CoolifyIntegrationRow,
): Promise<{ value: string; fingerprint: string | null; from: CopiedFrom | null }> {
  const sources = [
    input.value !== undefined && 'value',
    input.fromVariable !== undefined && 'fromVariable',
    input.fromApplication !== undefined && 'fromApplication',
  ].filter((n): n is string => n !== false);
  if (sources.length !== 1) {
    throw refuseCoolify(
      'COOLIFY_ENV_SOURCE_INVALID',
      `the body names ${sources.length === 0 ? 'neither value nor fromVariable nor fromApplication' : `${sources.length === 2 ? 'both ' : ''}${sources.join(' and ')}`}: send exactly one — value to set a literal, fromVariable (a project variable key) or fromApplication ({ resourceUuid, key } of another bound application) to copy a value core reads itself`,
      '/fromVariable',
    );
  }
  if (input.fromApplication !== undefined) {
    if (input.environment !== undefined) {
      throw refuseCoolify(
        'COOLIFY_ENV_SOURCE_INVALID',
        'environment qualifies a fromVariable and means nothing beside fromApplication: drop it',
        '/environment',
      );
    }
    const copied = await copiedValue(input, input.fromApplication);
    return { value: copied.value, fingerprint: null, from: copied.from };
  }
  if (input.fromVariable === undefined) {
    if (input.environment !== undefined) {
      throw refuseCoolify(
        'COOLIFY_ENV_SOURCE_INVALID',
        'environment qualifies a fromVariable and means nothing beside a plain value: drop it, or send fromVariable instead of value',
        '/environment',
      );
    }
    return { value: input.value as string, fingerprint: null, from: null };
  }
  const binds = row.environment;
  if (input.environment !== undefined && binds !== null && input.environment !== binds) {
    throw refuseCoolify(
      'COOLIFY_ENV_VARIABLE_ENVIRONMENT_MISMATCH',
      `environment \`${input.environment}\` is not the environment this binding deploys (\`${binds}\`): ${input.fromVariable} is read at \`${binds}\` only, omit environment or send \`${binds}\``,
      '/environment',
    );
  }
  const read = await readVariableForApp({
    projectId: input.projectId,
    key: input.fromVariable,
    environment: binds ?? input.environment ?? null,
  });
  if (!read.ok && read.reason === 'unknown') {
    throw refuseCoolify(
      'COOLIFY_ENV_VARIABLE_UNKNOWN',
      `the project holds no ${input.fromVariable.startsWith('secret://') ? 'stored secret at' : 'variable named'} ${input.fromVariable}; it holds ${read.held.join(', ') || 'none'}`,
      '/fromVariable',
    );
  }
  if (!read.ok) {
    throw refuseCoolify(
      'COOLIFY_ENV_VARIABLE_ENVIRONMENT_MISMATCH',
      `variable ${input.fromVariable} is held at ${named(read.held)} only, and this binding deploys \`${binds ?? input.environment ?? 'no declared environment'}\`: write it for that environment or for every environment`,
      '/fromVariable',
    );
  }
  return { value: read.value, fingerprint: read.fingerprint, from: null };
}

/** The application a copied value was read from, as the answer and the audit row name it. */
interface CopiedFrom {
  integrationId: string;
  resourceUuid: string;
  targetLabel: string;
  key: string;
}

/**
 * REQ-167: the value of another application's variable, read here and held only in memory. The
 * application counts as the project's own only where one of the project's Coolify bindings names it;
 * the read is one the agent's tier lets it make on that binding's environment. A missing key, an
 * application no binding names, and a value Coolify will not show are each refused by name, with
 * nothing written.
 */
async function copiedValue(
  input: EnvSetInput,
  from: FromApplication,
): Promise<{ value: string; from: CopiedFrom }> {
  const rows = await activeCoolifyIntegrations(input.projectId);
  const holder = rows.find(
    (r) =>
      (from.integrationId === undefined || r.id === from.integrationId) &&
      (r.config?.targets ?? []).some((t) => t.resourceUuid === from.resourceUuid),
  );
  if (!holder) {
    const bound = rows.flatMap((r) =>
      (r.config?.targets ?? []).map((t) => `${t.label}=${t.resourceUuid}`),
    );
    throw refuseCoolify(
      'COOLIFY_APPLICATION_NOT_BOUND',
      `fromApplication ${from.resourceUuid}${from.integrationId ? ` on binding ${from.integrationId}` : ''} is named by no Coolify binding of this project, so it is not the project's own and nothing was read or written; the project's bound applications: ${bound.join(', ') || 'none'}`,
      '/fromApplication/resourceUuid',
    );
  }
  await requireAgentTier(
    input.projectId,
    input.agency ?? 'unknown',
    { kind: 'environment', name: holder.environment },
    'read',
    COOLIFY_TIER_GRANTORS,
  );
  const target = requireTarget(holder, from.resourceUuid);
  const client = buildClient(buildContextFromBinding<CoolifyConfig, CoolifySecrets>(holder.pair));
  const read = await client.readApplicationEnvValue(target.resourceUuid, from.key);
  if (read.kind === 'missing') {
    throw refuseCoolify(
      'COOLIFY_ENV_KEY_UNKNOWN',
      `application ${target.label} (${target.resourceUuid}) holds no production variable named ${from.key}, so nothing was written; GET /api/projects/${input.projectId}/integrations/coolify/env?resourceUuid=${target.resourceUuid} lists the ones it holds`,
      '/fromApplication/key',
    );
  }
  if (read.kind === 'hidden') {
    throw refuseCoolify(
      'COOLIFY_ENV_SOURCE_UNREADABLE',
      `Coolify answers ${from.key} of ${target.label} without its value, as it does to a token lacking api.ability:read:sensitive, so nothing was written: widen the token on connection ${holder.pair.connection.id} to read:sensitive in Coolify`,
      '/fromApplication',
    );
  }
  return {
    value: read.value,
    from: {
      integrationId: holder.id,
      resourceUuid: target.resourceUuid,
      targetLabel: target.label,
      key: from.key,
    },
  };
}

/** Create the variable, or update it where the application already holds that key. */
export async function setCoolifyEnv(input: EnvSetInput) {
  const { row, target, client } = await scoped(input);
  if (input.fromApplication !== undefined) {
    await requireAgentTier(
      input.projectId,
      input.agency ?? 'unknown',
      { kind: 'environment', name: row.environment },
      'configure',
      COOLIFY_TIER_GRANTORS,
    );
  }
  const source = await sourceOf(input, row);
  const held = await heldKey(client, target, input.key);
  const env = { key: input.key, value: source.value };
  await audited(
    row,
    target,
    input,
    held ? 'deploy.env.updated' : 'deploy.env.created',
    () =>
      held
        ? client.updateApplicationEnv(target.resourceUuid, env)
        : client.createApplicationEnv(target.resourceUuid, env),
    source.fingerprint,
    source.from,
  );
  return {
    ...where(row, target),
    key: input.key,
    action: held ? ('updated' as const) : ('created' as const),
    ...(source.fingerprint
      ? { fromVariable: input.fromVariable, fingerprint: source.fingerprint }
      : {}),
    ...(source.from ? { fromApplication: source.from } : {}),
    redeploy: await redeployAfter(input, row, target),
  };
}

/** Delete a variable the application holds; a key it does not hold is refused by name. */
export async function deleteCoolifyEnv(input: EnvWriteInput) {
  const { row, target, client } = await scoped(input);
  const held = await heldKey(client, target, input.key);
  if (!held) {
    throw refuseCoolify(
      'COOLIFY_ENV_KEY_UNKNOWN',
      `application ${target.label} (${target.resourceUuid}) holds no production variable named ${input.key}; GET /api/projects/${input.projectId}/integrations/coolify/env lists the ones it holds`,
    );
  }
  await audited(row, target, input, 'deploy.env.deleted', () =>
    client.deleteApplicationEnv(target.resourceUuid, held.uuid),
  );
  return {
    ...where(row, target),
    key: input.key,
    action: 'deleted' as const,
    redeploy: await redeployAfter(input, row, target),
  };
}

async function heldKey(client: ReturnType<typeof buildClient>, target: CoolifyTarget, key: string) {
  const keys = await client.listApplicationEnvKeys(target.resourceUuid);
  return keys.find((k) => k.key === key && !k.isPreview) ?? null;
}

/**
 * One outbound delivery per env write, written before the call and closed after it, as a deploy
 * and a cancel are. It names the key, the application and the actor; no value, and on a
 * failure Coolify's status and route, never its answer body.
 */
async function audited(
  row: CoolifyIntegrationRow,
  target: CoolifyTarget,
  input: EnvWriteInput & { fromVariable?: string | undefined },
  eventName: string,
  call: () => Promise<void>,
  fingerprint: string | null = null,
  from: CopiedFrom | null = null,
): Promise<void> {
  const deliveryId = await recordDelivery({
    bindingId: row.id,
    direction: 'outbound',
    eventName,
    payload: {
      keys: [input.key],
      targetId: target.id,
      targetLabel: target.label,
      resourceUuid: target.resourceUuid,
      actorId: input.actorId,
      runId: null,
      environment: row.environment,
      ...(fingerprint ? { fromVariable: input.fromVariable, fingerprint } : {}),
      ...(from ? { fromApplication: from } : {}),
    },
    requestId: `env:${row.id}:${Date.now()}-${randomUUID().slice(0, 8)}`,
    status: 'pending',
  });
  const started = Date.now();
  try {
    await call();
  } catch (err) {
    await updateDelivery(deliveryId, {
      status: 'failed',
      errorMessage:
        err instanceof CoolifyApiError
          ? `Coolify answered HTTP ${err.status} to ${err.route ?? 'the env call'}`
          : 'the env call to Coolify failed before an answer',
      durationMs: Date.now() - started,
      completedAt: new Date(),
    });
    throw cannotWrite(row, err) ?? err;
  }
  await updateDelivery(deliveryId, {
    status: 'ok',
    response: { keys: [input.key] },
    durationMs: Date.now() - started,
    completedAt: new Date(),
  });
}

/**
 * Coolify's 403 to an env write is its token lacking `api.ability:write`: refused by name, naming the
 * connection whose token it is, never passed on as a generic COOLIFY_API_ERROR (ISS-938).
 */
function cannotWrite(row: CoolifyIntegrationRow, err: unknown) {
  if (!(err instanceof CoolifyApiError) || err.status !== 403) return null;
  if (coolifyAbilityForRoute(err.route) !== 'write') return null;
  return refuseCoolify(
    'COOLIFY_TOKEN_CANNOT_WRITE',
    `the Coolify token on connection ${row.pair.connection.id} lacks api.ability:write, which ${err.route} requires: widen that token's abilities in Coolify, or put a write-capable token on the connection (PATCH /api/integration-connections/${row.pair.connection.id} with secrets)`,
  );
}

/** The deploy act, for the one application written to; `null` when no redeploy was asked. */
async function redeployAfter(
  input: EnvWriteInput,
  row: CoolifyIntegrationRow,
  target: CoolifyTarget,
) {
  if (!input.redeploy) return null;
  // the commit is unchanged and the env is not: a redeploy on purpose, never answered as sent
  return runCoolifyDeploy({
    projectId: input.projectId,
    integrationId: row.id,
    targetLabels: [target.label],
    redeploy: true,
  });
}
