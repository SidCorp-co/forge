/**
 * ISS-925 — the Coolify controls beside `deploy`: stopping one and knowing which application a
 * target actually is.
 *
 * Forge reached 4 of Coolify's operations, and the gaps that cost an
 * operator most were reachable: a build that is making the wrong thing ran
 * to completion, and a deploy target was a uuid transcribed out of another browser tab. A release
 * repairs forward (ISS-1638): no control here undoes a deploy.
 *
 * These live beside `commands.ts` rather than inside it because that module is
 * the deploy path and has its own size budget; both are called by the REST
 * routes and the MCP tool, and neither checks authorisation — the surface does.
 */

import { randomUUID } from 'node:crypto';
import { DEPLOY_CONFIRM_WINDOW_MS } from '@forge/contracts/pipeline';
import {
  buildClient,
  CoolifyApiError,
  type CoolifyApplicationSummary,
  type CoolifyConfig,
  type CoolifySecrets,
  type CoolifyTarget,
  summarizeApplication,
} from '../integrations/deploy/index.js';
import {
  buildContextFromBinding,
  findLastOutbound,
  recordDelivery,
  updateDelivery,
} from '../integrations/index.js';
import {
  activeCoolifyIntegrations,
  type CoolifyIntegrationRow,
  refuseCoolify,
  resolveIntegrationRow,
} from './coolify-commands.js';
import { enqueueCoolifyConfirm } from './coolify-confirm.js';
import { liveActionNeedsHumanConfirm } from './release-coolify.js';

/** A bound target with the identity Coolify reports for it. */
interface CoolifyTargetIdentity extends CoolifyApplicationSummary {
  targetId: string;
  label: string;
  /** `false` when Coolify does not list this `resourceUuid` at all. */
  found: boolean;
}

interface CoolifyControlOutcome {
  integrationId: string;
  /** `true` only when Coolify accepted the action and named what it started. */
  performed: boolean;
  pendingHumanConfirm: boolean;
  deploymentUuid: string | null;
  detail?: string;
}

/**
 * The same list, for an integration Forge already holds the credential for —
 * what the MCP tool and the bound-target panel use.
 */
export async function listApplicationsForIntegration(input: {
  projectId: string;
  integrationId?: string | undefined;
}): Promise<{ integrationId: string; applications: CoolifyApplicationSummary[] }> {
  const row = await requireIntegration(input);
  const ctx = buildContextFromBinding<CoolifyConfig, CoolifySecrets>(row.pair);
  return {
    integrationId: row.id,
    applications: (await buildClient(ctx).listApplications()).map(summarizeApplication),
  };
}

function requireRow(rows: CoolifyIntegrationRow[], input: { integrationId?: string | undefined }) {
  const row = resolveIntegrationRow(rows, input);
  if (!row) {
    throw refuseCoolify(
      'COOLIFY_INTEGRATION_UNRESOLVED',
      'project has no active Coolify integration',
    );
  }
  return row;
}

export async function requireIntegration(input: {
  projectId: string;
  integrationId?: string | undefined;
}) {
  return requireRow(await activeCoolifyIntegrations(input.projectId), input);
}

function targetsOf(row: CoolifyIntegrationRow): CoolifyTarget[] {
  return (row.config as CoolifyConfig | null)?.targets ?? [];
}

/**
 * The one target the caller means: an explicit `resourceUuid`, else the sole
 * target. Several targets and no name is ambiguous — an application picked for the
 * caller is the wrong application.
 */
export function requireTarget(row: CoolifyIntegrationRow, resourceUuid?: string): CoolifyTarget {
  const targets = targetsOf(row);
  if (targets.length === 0) {
    throw refuseCoolify(
      'COOLIFY_TARGET_UNRESOLVED',
      'integration has no deploy targets configured',
    );
  }
  if (!resourceUuid) {
    const sole = targets.length === 1 ? targets[0] : undefined;
    if (!sole) {
      throw refuseCoolify(
        'COOLIFY_TARGET_UNRESOLVED',
        `integration has ${targets.length} targets — pass resourceUuid (${targets.map((t) => `${t.label}=${t.resourceUuid}`).join(', ')})`,
      );
    }
    return sole;
  }
  const match = targets.find((t) => t.resourceUuid === resourceUuid);
  if (!match) {
    throw refuseCoolify(
      'COOLIFY_TARGET_UNRESOLVED',
      `resourceUuid ${resourceUuid} is not a deploy target of this integration`,
    );
  }
  return match;
}

/**
 * Every bound target of one integration, resolved against what Coolify lists.
 * One `listApplications()` call for the whole set, so a five-target binding
 * costs one round trip and a target Coolify does not know reads `found:false`
 * rather than throwing the whole panel away.
 */
export async function resolveCoolifyTargets(input: {
  projectId: string;
  integrationId?: string | undefined;
}): Promise<{ integrationId: string; targets: CoolifyTargetIdentity[] }> {
  const row = await requireIntegration(input);
  const ctx = buildContextFromBinding<CoolifyConfig, CoolifySecrets>(row.pair);
  const apps = await buildClient(ctx).listApplications();
  const byUuid = new Map(apps.map((a) => [a.uuid, a]));
  return {
    integrationId: row.id,
    targets: targetsOf(row).map((t) => {
      const app = byUuid.get(t.resourceUuid);
      const identity = app
        ? summarizeApplication(app)
        : {
            uuid: t.resourceUuid,
            name: null,
            fqdn: null,
            gitRepository: null,
            gitBranch: null,
            gitCommitSha: null,
            status: null,
          };
      return { targetId: t.id, label: t.label, found: Boolean(app), ...identity };
    }),
  };
}

/**
 * Cancel a deployment this integration started. Nothing new confirms it:
 * Coolify reports `cancelled-by-user`, which `confirm.ts` already classifies as
 * a failure, so the in-flight poll settles the run on its next tick.
 */
export async function runCoolifyCancel(input: {
  projectId: string;
  integrationId?: string | undefined;
  deploymentUuid?: string | undefined;
}): Promise<CoolifyControlOutcome> {
  const row = await requireIntegration(input);
  if (await liveActionNeedsHumanConfirm(input.projectId, row.pair.binding)) {
    return pendingProd(row.id, 'cancel');
  }

  let deploymentUuid = input.deploymentUuid ?? null;
  if (!deploymentUuid) {
    const last = await findLastOutbound(row.id);
    const response = (last?.response ?? null) as { deployment_uuid?: string } | null;
    deploymentUuid = response?.deployment_uuid ?? null;
  }
  if (!deploymentUuid) {
    throw refuseCoolify(
      'COOLIFY_DEPLOYMENT_UNNAMED',
      'no deployment to cancel — this integration has recorded none, pass deploymentUuid',
    );
  }

  const ctx = buildContextFromBinding<CoolifyConfig, CoolifySecrets>(row.pair);
  const uuid = deploymentUuid;
  return performControl({
    row,
    eventName: 'deploy.cancel.requested',
    payload: { deploymentUuid: uuid },
    call: async () => {
      const res = await buildClient(ctx).cancelDeployment(uuid);
      return { deploymentUuid: res.deployment_uuid ?? uuid, detail: res.status ?? res.message };
    },
  });
}

function pendingProd(integrationId: string, action: string): CoolifyControlOutcome {
  return {
    integrationId,
    performed: false,
    pendingHumanConfirm: true,
    deploymentUuid: null,
    detail: `${action} against a binding that reaches the production environment is not dispatched without a human — confirm it, or give the project document's production environment \`deployment.trigger: "on-land"\``,
  };
}

/**
 * One outbound delivery per control action, written before the call and closed
 * after it, so a cancel appears in the audit log the same way a
 * deploy does rather than being the two actions nothing recorded.
 */
async function performControl(args: {
  row: CoolifyIntegrationRow;
  eventName: string;
  payload: Record<string, unknown>;
  /** When set, a `coolify.confirm` poll is queued for the resulting build. */
  targetLabel?: string;
  call: () => Promise<{ deploymentUuid: string; detail?: string | undefined }>;
}): Promise<CoolifyControlOutcome> {
  const { row } = args;
  const deliveryId = await recordDelivery({
    bindingId: row.id,
    direction: 'outbound',
    eventName: args.eventName,
    payload: { ...args.payload, runId: null, environment: row.environment },
    requestId: `control:${row.id}:${Date.now()}-${randomUUID().slice(0, 8)}`,
    status: 'pending',
  });
  const started = Date.now();
  try {
    const { deploymentUuid, detail } = await args.call();
    await updateDelivery(deliveryId, {
      status: 'ok',
      response: { deployment_uuid: deploymentUuid, detail: detail ?? null },
      durationMs: Date.now() - started,
      completedAt: new Date(),
    });
    if (args.targetLabel) {
      await enqueueCoolifyConfirm(
        {
          jobKind: 'coolify.confirm',
          bindingId: row.id,
          runId: null,
          deliveryId,
          deploymentUuid,
          targetLabel: args.targetLabel,
          deadlineAt: new Date(Date.now() + DEPLOY_CONFIRM_WINDOW_MS).toISOString(),
        },
        { startAfterSeconds: 0 },
      );
    }
    return {
      integrationId: row.id,
      performed: true,
      pendingHumanConfirm: false,
      deploymentUuid,
      ...(detail ? { detail } : {}),
    };
  } catch (err) {
    const message =
      err instanceof CoolifyApiError
        ? `${err.message}${err.body ? `: ${err.body.slice(0, 400)}` : ''}`
        : err instanceof Error
          ? err.message
          : 'unknown error';
    await updateDelivery(deliveryId, {
      status: 'failed',
      errorMessage: message,
      durationMs: Date.now() - started,
      completedAt: new Date(),
    });
    throw refuseCoolify('COOLIFY_CONTROL_FAILED', message);
  }
}
