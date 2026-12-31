// The owner's word about which Sentry projects his project's errors come from (ISS-1456): the act's
// card sent him to the Integrations page, the one Forge act a room had no door to. This act sets a
// Sentry connection's non-secret fields, its label and its project targets, as he said them, through
// the check the connection's own PATCH makes (`integrations/connection-config-patch.ts`), as him: his
// account must admin the organization holding it. A secret is never taken from a room: any other
// field is refused by name, and a secret's value is not kept on the room's record (`keptConnectionInput`).

import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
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
const SECRET = /token|secret|password|key|credential|dsn/i;

/** What the room's record keeps of `connection`: the settable fields, and every other field's name alone. */
export function keptConnectionInput(input: SupportForgeActRequest): SupportForgeActRequest {
  if (!input.connection) return input;
  const kept = Object.fromEntries(
    Object.entries(input.connection).map(([k, v]) => [k, SETTABLE.has(k) ? v : '(not kept)']),
  );
  return { ...input, connection: kept };
}

function fieldRefusal(fields: Record<string, unknown>): OpsOutcome<never> | null {
  const other = Object.keys(fields).filter((k) => !SETTABLE.has(k));
  const secret = other.find((k) => SECRET.test(k));
  if (secret !== undefined) {
    return no(
      'SUPPORT_CONNECTION_SECRET',
      `/connection/${secret}`,
      `\`${secret}\` is a secret, and Forge never takes a secret from a room: its value was not kept. The owner sets it himself on the Integrations page, never in chat. Nothing was done`,
    );
  }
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
  const shape = fieldRefusal(fields);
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
  // the connection PATCH's own gate: an admin of the organization holding it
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
