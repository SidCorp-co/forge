// ISS-1456: the owner sets a Sentry connection's label and targets from his room, as him, through the connection
// PATCH's own check (`integrations/connection-config-patch.ts`); a secret is refused by name and never kept.

import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
import { containsSecret } from '@forge/observability';
import {
  listConnectionsOfOrg,
  notifyConnectionChanged,
  patchedConnectionConfig,
  updateConnection,
} from '../integrations/index.js';
import { actorFor, orgResource, requireOrgCan } from '../permissions/index.js';
import { projectArchiveHead } from '../projects/index.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';

const SETTABLE = new Set(['label', 'targets']);
const SECRET = /token|secret|passw|key|credential|dsn|jwt|bearer|serviceaccount/i;

function secretAt(value: unknown, path: string): string | null {
  if (typeof value === 'string') return containsSecret(value) ? path : null;
  const entries: [string, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [String(i), v])
    : value && typeof value === 'object'
      ? Object.entries(value)
      : [];
  for (const [k, v] of entries) {
    if (containsSecret(k)) return `${path}/(a field named like a secret)`;
    if (!Array.isArray(value) && SECRET.test(k)) return `${path}/${k}`;
    const inner = secretAt(v, `${path}/${k}`);
    if (inner) return inner;
  }
  return null;
}

export function connectionSecretAt(input: SupportForgeActRequest): string | null {
  return secretAt(input.item, '/item') ?? secretAt(input.connection ?? {}, '/connection');
}

export function keptConnectionInput(input: SupportForgeActRequest): SupportForgeActRequest {
  if (input.act !== 'connection.set' && !input.connection) return input;
  const secret = connectionSecretAt(input);
  if (secret) {
    return {
      ...input,
      ...(secret.startsWith('/item') ? { item: '(not kept)' } : {}),
      connection: { notKept: `a secret was sent at ${secret}` },
    };
  }
  if (!input.connection) return input;
  const kept = Object.fromEntries(
    Object.entries(input.connection).map(([k, v]) => [k, SETTABLE.has(k) ? v : '(not kept)']),
  );
  return { ...input, connection: kept };
}

function fieldRefusal(input: SupportForgeActRequest): OpsOutcome<never> | null {
  const fields = input.connection ?? {};
  const secret = connectionSecretAt(input);
  if (secret !== null) {
    return no(
      'SUPPORT_CONNECTION_SECRET',
      secret,
      `${secret} holds a secret, and Forge never takes a secret from a room: its value was not kept, on the connection or the room's record. The owner sets the connection's token himself on the Integrations page, never in chat; send the rest again without it. Nothing was done`,
    );
  }
  const other = Object.keys(fields).filter((k) => !SETTABLE.has(k));
  if (other.length) {
    return no(
      'SUPPORT_FORGE_ACT_SHAPE',
      `/connection/${other[0]}`,
      `connection.set changes a Sentry connection's label and targets only, not ${other.map((k) => `\`${k}\``).join(', ')}; send { label?, targets? }. Nothing was done`,
    );
  }
  if (!Object.keys(fields).length) {
    return no(
      'SUPPORT_FORGE_ACT_SHAPE',
      '/connection',
      'connection.set takes what he changed: { label?, targets? }. Nothing was done',
    );
  }
  return null;
}

export async function setConnectionAsOwner(
  input: SupportForgeActRequest,
  at: { projectId: string; userId: string },
): Promise<OpsOutcome<{ key: string; recorded: string }>> {
  const fields = input.connection ?? {};
  const shape = fieldRefusal(input);
  if (shape) return shape;
  const head = await projectArchiveHead(at.projectId);
  if (!head?.orgId) {
    return no(
      'SUPPORT_CONNECTION_UNKNOWN',
      '/item',
      'this project has no organization holding connections. Nothing was done',
    );
  }
  const sentry = (await listConnectionsOfOrg(head.orgId)).filter(
    (c) => c.provider === 'sentry' && c.ownerType === 'org',
  );
  const named = sentry.find((c) => c.id === input.item || c.displayName === input.item);
  if (!named) {
    const held = sentry.map((c) => `\`${c.displayName}\``).join(', ') || 'none';
    return no(
      'SUPPORT_CONNECTION_UNKNOWN',
      '/item',
      `${JSON.stringify(input.item)} names no Sentry connection of this project's organization (it holds: ${held}); send its label or id. Nothing was done`,
    );
  }
  await requireOrgCan(actorFor(at.userId), 'org.admin', orgResource(head.orgId));
  const label = typeof fields.label === 'string' ? fields.label.trim() : undefined;
  if (fields.label !== undefined && (!label || label.length > 120)) {
    return no(
      'SUPPORT_FORGE_ACT_SHAPE',
      '/connection/label',
      'label is the connection’s name, 1 to 120 characters. Nothing was done',
    );
  }
  const checked = patchedConnectionConfig(
    named,
    fields.targets === undefined ? {} : { targets: fields.targets },
  );
  if (!checked.ok) {
    const refusals =
      'invalid' in checked
        ? checked.invalid.issues.map((i) => ({
            code: 'CONFIG_REFUSED',
            path: `/connection/${i.path.join('/')}`,
            detail: `${i.message}. Nothing was done`,
          }))
        : checked.unfit.map((u) => ({ ...u, detail: `${u.detail}. Nothing was done` }));
    return { ok: false, refusals };
  }
  const updated = await updateConnection(named.id, {
    ...(fields.targets !== undefined ? { config: checked.config } : {}),
    ...(label ? { displayName: label } : {}),
  });
  if (!updated)
    return no(
      'SUPPORT_CONNECTION_UNKNOWN',
      '/item',
      'the connection was removed meanwhile. Nothing was done',
    );
  notifyConnectionChanged(named.provider, named.id);
  const targets = (checked.config.targets as { label: string }[] | undefined) ?? [];
  return {
    ok: true,
    value: {
      key: named.id,
      recorded: `Sentry connection ${updated.displayName}: ${targets.length ? `targets ${targets.map((t) => t.label).join(', ')}` : 'no targets'}`,
    },
  };
}
