/**
 * The two Coolify log reads: a deployment's build log and a target's live container log. Served
 * over REST by coolify-routes.ts, which the forge CLI calls.
 */

import {
  type CoolifyConfig,
  fetchCoolifyDeploymentLogs,
  fetchCoolifyRuntimeLogs,
} from '../integrations/deploy/index.js';
import { findLastOutbound } from '../integrations/index.js';
import {
  activeCoolifyIntegrations,
  refuseCoolify,
  resolveIntegrationRow,
} from '../release-batch/index.js';

interface LogsInput {
  integrationId?: string | undefined;
  deploymentUuid?: string | undefined;
  resourceUuid?: string | undefined;
  lines?: number | undefined;
}

/** A deployment's build log: the named deployment, else the integration's last outbound one. */
export async function coolifyDeploymentLogs(projectId: string, input: LogsInput) {
  const row = resolveIntegrationRow(await activeCoolifyIntegrations(projectId), input);
  if (!row)
    return { integrationId: null, deploymentUuid: null, logs: null, reason: 'no-integration' };
  const last = input.deploymentUuid ? null : await findLastOutbound(row.id);
  const deploymentUuid =
    input.deploymentUuid ??
    (last?.response as { deployment_uuid?: string } | null)?.deployment_uuid ??
    null;
  if (!deploymentUuid) {
    return { integrationId: row.id, deploymentUuid: null, logs: null, reason: 'no-deployment' };
  }
  return {
    integrationId: row.id,
    ...(await fetchCoolifyDeploymentLogs(row.pair, deploymentUuid, input.lines)),
  };
}

/** What a running-log read takes. Anything else asked of its door is refused `COOLIFY_LOG_READ_ONLY`. */
export const RUNTIME_LOG_KEYS = ['integrationId', 'environment', 'resourceUuid', 'lines'] as const;

const ADD_BINDING =
  'add one: connect Coolify and bind it to the project as a deploy binding (Integrations, or POST /api/projects/:projectId/integrations)';
const ADD_TARGET =
  "add the Coolify application it deploys to that binding's targets (GET /api/projects/:projectId/integrations/coolify/applications lists them)";

/** The bindings of the named environment, or all of them where none is named. */
async function logBindings(projectId: string, environment: string | undefined) {
  const rows = await activeCoolifyIntegrations(projectId);
  const inEnvironment = environment ? rows.filter((r) => r.environment === environment) : rows;
  if (inEnvironment.length > 0) return inEnvironment;
  const which = environment ? `environment \`${environment}\`` : 'this project';
  const held = rows.length
    ? `; the bound environments are ${rows.map((r) => r.environment ?? `none (binding ${r.id})`).join(', ')}, and the project document's environments name the binding that deploys each`
    : '';
  throw refuseCoolify(
    'COOLIFY_LOG_BINDING_MISSING',
    `${which} has no Coolify deploy binding, so there is no container log to read; ${ADD_BINDING}${held}`,
    environment ? '/environment' : '',
  );
}

/**
 * The live container log of one target: the named resourceUuid where the binding deploys it, else
 * the binding's sole target. Read-only, and only an application the project's own binding names.
 * For a docker-compose application Coolify returns one container's log, whichever target is named.
 */
export async function coolifyRuntimeLogs(
  projectId: string,
  input: LogsInput & { environment?: string | undefined },
) {
  const rows = await logBindings(projectId, input.environment);
  // never null: `logBindings` answered at least one row, so anything unresolved is refused inside
  const row = resolveIntegrationRow(rows, input) as (typeof rows)[number];
  const targets = (row.config as CoolifyConfig | null)?.targets ?? [];
  if (targets.length === 0) {
    throw refuseCoolify(
      'COOLIFY_LOG_BINDING_MISSING',
      `deploy binding ${row.id} names no target, so there is no container log to read; ${ADD_TARGET}`,
    );
  }
  const bound = targets.map((t) => t.resourceUuid);
  if (input.resourceUuid && !bound.includes(input.resourceUuid)) {
    throw refuseCoolify(
      'COOLIFY_LOG_TARGET_NOT_BOUND',
      `${input.resourceUuid} is no target of deploy binding ${row.id}; this door reads only the applications the project's binding deploys: ${bound.join(', ')}`,
      '/resourceUuid',
    );
  }
  const resourceUuid = input.resourceUuid ?? (bound.length === 1 ? bound[0] : undefined);
  if (!resourceUuid) {
    throw refuseCoolify(
      'COOLIFY_TARGET_UNRESOLVED',
      'this integration has several targets — pass resourceUuid, as GET /integrations/coolify lists them',
    );
  }
  return {
    integrationId: row.id,
    ...(await fetchCoolifyRuntimeLogs(row.pair, resourceUuid, input.lines)),
  };
}
