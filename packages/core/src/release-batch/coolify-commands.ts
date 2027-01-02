/**
 * The Coolify deploy commands, for every surface that offers them.
 *
 * The REST routes under `/api/projects/:projectId/integrations/coolify/…`
 * (`integration-door/coolify-routes.ts`) and the release batch call the same
 * functions rather than restating the branch rules — `deploy` in particular decides whether a
 * PROD binding may dispatch, and that decision must not exist twice.
 *
 * Authorisation is the CALLER's job: each surface knows its own principal.
 * Nothing here checks membership.
 */

import type { CoolifyRefusalCode } from '@forge/contracts/integrations';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues, pipelineRuns } from '../db/schema.js';
import type { CoolifyConfig } from '../integrations/deploy/index.js';
import {
  bindingHealth,
  effectiveConfig,
  findLastOutboundForTarget,
  listActiveDeployBindingsForProvider,
  openDeployBreakers,
  withBindingHealth,
} from '../integrations/index.js';
import { refuser } from '../lib/refusal.js';
import { gateOf, readDeployMap } from '../project-config/index.js';
import { assertApprovalAllowsAttempt, refuseApprovalRequired } from './approvals.js';
import { assertHeadIsApproved } from './coolify-approved-head.js';
import { assertDeclaredGate, gateAtProduction } from './declared-gate.js';
import type { DeployCaller } from './deploy-once.js';
import { resolveReleaseDeclaration } from './gate.js';
import { readRunMethod } from './method.js';
import { isOpenReleaseBatchRun } from './queries.js';
import { refuseRelease } from './refuse.js';
import {
  bindingReachesProduction,
  type DispatchOutcome,
  dispatchCoolifyDeployDirect,
  tryDispatchCoolifyRelease,
} from './release-coolify.js';

/** A Coolify rule refused by name, in the one refusal envelope. */
export const refuseCoolify = refuser<CoolifyRefusalCode>('COOLIFY_REFUSED');

/**
 * Active Coolify bindings for a project, flattened to the shape the commands
 * consume. `id` is the BINDING id (== old project_integration id for
 * backfilled rows, so the runner-facing `integrationId` values are stable).
 * Health is the binding's as it reads it (`bindingHealth`), the breaker the owning connection's; config is the effective
 * connection⊕binding overlay. `pair` is retained for the log commands.
 */
export async function activeCoolifyIntegrations(projectId: string) {
  const [pairs, map] = await Promise.all([
    listActiveDeployBindingsForProvider(projectId, 'coolify').then(withBindingHealth),
    readDeployMap(projectId),
  ]);
  return pairs.map((pair) => ({
    id: pair.binding.id,
    /** The project-document environment this binding deploys; null where none names it. */
    environment: map.environments.get(pair.binding.id)?.name ?? null,
    config: effectiveConfig<CoolifyConfig>(pair),
    lastHealthStatus: bindingHealth(pair).status,
    breakerOpenedAt: pair.connection.breakerOpenedAt,
    pair,
  }));
}

export type CoolifyIntegrationRow = Awaited<ReturnType<typeof activeCoolifyIntegrations>>[number];

/**
 * Pick the one integration the caller means: an explicit `integrationId`, else
 * the project's sole active integration. Returns null when the project has
 * none — the only case the caller must shape itself, because each command's
 * "nothing configured" payload names different fields.
 */
export function resolveIntegrationRow<T extends { id: string }>(
  rows: T[],
  input: { integrationId?: string | undefined },
): T | null {
  const row = input.integrationId
    ? rows.find((r) => r.id === input.integrationId)
    : rows.length === 1
      ? rows[0]
      : undefined;
  if (row) return row;
  // ISS-938: the parameter is a deploy binding's id; a connection's id was refused as if unknown
  const held = rows.length ? rows.map((r) => r.id).join(', ') : 'none';
  if (input.integrationId) {
    throw refuseCoolify(
      'COOLIFY_INTEGRATION_UNRESOLVED',
      `integrationId ${input.integrationId} is not an active Coolify deploy binding of this project: it takes the deploy binding's id, never a connection's; this project's bindings are ${held}`,
      '/integrationId',
    );
  }
  if (rows.length === 0) return null;
  throw refuseCoolify(
    'COOLIFY_INTEGRATION_UNRESOLVED',
    `multiple active Coolify integrations — pass integrationId, the deploy binding's id: ${held}`,
  );
}

export async function listCoolifyIntegrations(projectId: string) {
  const rows = await activeCoolifyIntegrations(projectId);
  return {
    integrations: rows.map((row) => ({
      id: row.id,
      environment: row.environment,
      targets: ((row.config as CoolifyConfig | null)?.targets ?? []).map((t) => ({
        id: t.id,
        label: t.label,
        resourceUuid: t.resourceUuid,
      })),
      databases: (row.config as CoolifyConfig | null)?.databases ?? [],
      lastHealthStatus: row.lastHealthStatus,
      breakerOpen: row.breakerOpenedAt !== null,
    })),
  };
}

const shape = (outcome: DispatchOutcome) => ({
  dispatched: outcome.dispatched,
  pendingHumanConfirm: outcome.pendingHumanConfirm,
  integrationIds: outcome.integrationIds,
  ...(outcome.reason ? { reason: outcome.reason } : {}),
  // ISS-1116: the deploy already sent that answered this call, and one a redeploy went out over
  ...(outcome.alreadySent ? { alreadySent: outcome.alreadySent } : {}),
  ...(outcome.redeployedOver ? { redeployedOver: outcome.redeployedOver } : {}),
  // ISS-1096: a production deploy parked for a person's confirm says who presses it, and that the run waits
  ...(outcome.waitsOn ? { waitsOn: outcome.waitsOn } : {}),
});

/**
 * The only thing establishing, before production changes, that this session's credential reaches
 * the half that records what the deploy did (ISS-1211).
 *
 * It read as a method gate and never was one: `readRunMethod` answers non-null for any
 * announcement, `loaded: false` included. ISS-1276 removed the method gate at `finish` and renamed
 * this to say what it checks — a run announcing that its method would not load still deploys.
 */
// the call it asks for is named whole, with this run's ids and its body, never an elided route (ISS-836)
export const releaseDeployBeforeRecording = (projectId: string, runId: string): string =>
  'this release run has recorded nothing on its release batch, so nothing ' +
  'shows the credential it runs on can record what this deploy would do. Make one call first: ' +
  `POST /api/projects/${projectId}/release-batches/${runId}/method ` +
  '{ "skill": "<the skill you work from>", "loaded": true } says what you are working from, and ' +
  '`"loaded": false` with a `"detail"` saying why is a valid answer; then deploy. ' +
  'A release deploy is refused before production changes, never after.';

/** Whether a release run's deploy reaches production; a binding no environment names is refused, never guessed (ISS-2115). */
async function deployReachesProduction(
  projectId: string,
  integrationId: string | undefined,
  targetLabels?: readonly string[],
): Promise<boolean> {
  const rows = await activeCoolifyIntegrations(projectId);
  if (!integrationId && rows.length !== 1) return true;
  const row = resolveIntegrationRow(rows, { integrationId });
  if (!row) return true;
  if (await bindingReachesProduction(projectId, row, targetLabels)) return true;
  if (row.environment === null) {
    throw refuseCoolify(
      'COOLIFY_INTEGRATION_UNRESOLVED',
      `deploy binding ${row.id} is named by no environment of the project document, so nothing says whether it reaches production and the release approval cannot be read for it: declare it as an environment's deployment binding (GET then PUT /api/projects/${projectId}/config), then deploy`,
      '/integrationId',
    );
  }
  return false;
}

async function namedTarget(projectId: string, integrationId: string | undefined, target: string) {
  const row = resolveIntegrationRow(await activeCoolifyIntegrations(projectId), { integrationId });
  const held = ((row?.config as CoolifyConfig | null)?.targets ?? []).map((t) => t.label);
  if (!row || !held.includes(target)) {
    throw refuseCoolify(
      'COOLIFY_TARGET_UNRESOLVED',
      row
        ? `binding ${row.id} holds no target labelled "${target}"; it holds ${held.map((l) => `"${l}"`).join(', ')}. Nothing was deployed: name one of those, or send no target to deploy every one`
        : `this project has no active Coolify deploy binding, so no target "${target}" to deploy. Nothing was deployed`,
      '/target',
    );
  }
  return { integrationId: row.id, targetLabels: [target] };
}

type DeployAsked = Parameters<typeof deployAsked>[0];

export async function runCoolifyDeploy(asked: DeployAsked) {
  if (asked.target === undefined) return deployAsked(asked);
  const { target, ...rest } = asked;
  return deployAsked({
    ...rest,
    ...(await namedTarget(asked.projectId, asked.integrationId, target)),
  });
}

async function deployAsked(input: {
  projectId: string;
  issueId?: string | undefined;
  pipelineRunId?: string | undefined;
  integrationId?: string | undefined;
  /**
   * The labels of the binding's targets to deploy, and no others: a web-only deploy (REQ-39 BC-7),
   * which the fast lane's guard sends (`fast-lane/deploy.ts:deployWebOnly`), and the redeploy of
   * the one application an env write changed (`coolify-env.ts`); never with a release run. Absent,
   * every target of each binding deploys.
   */
  targetLabels?: readonly string[] | undefined;
  target?: string | undefined;
  /** Who asked, recorded on what is sent, so a repeat answers by whom it was sent (ISS-1116). */
  sentBy?: DeployCaller | undefined;
  /**
   * Send it although the same deploy was already sent (`deploy-once.ts`): the caller's explicit ask,
   * as after an env write, which the commit alone does not show.
   */
  redeploy?: boolean | undefined;
}) {
  const { projectId } = input;
  const targetLabels = input.targetLabels ? { targetLabels: input.targetLabels } : {};
  const ask = { sentBy: input.sentBy ?? null, redeploy: input.redeploy === true };

  if (input.pipelineRunId && !input.issueId) {
    if (!(await isOpenReleaseBatchRun(projectId, input.pipelineRunId))) {
      throw refuseRelease(
        'RELEASE_RUN_NOT_OPEN',
        `pipelineRunId ${input.pipelineRunId} is not an open release-batch run for this project`,
        '/pipelineRunId',
      );
    }
    if ((await readRunMethod(input.pipelineRunId)) === null) {
      throw refuseRelease(
        'RELEASE_NOTHING_RECORDED',
        releaseDeployBeforeRecording(projectId, input.pipelineRunId),
      );
    }
    if (await deployReachesProduction(projectId, input.integrationId)) {
      await assertApprovalAllowsAttempt(input.pipelineRunId, projectId);
      await assertHeadIsApproved({
        projectId,
        runId: input.pipelineRunId,
        bindingIds: input.integrationId
          ? [input.integrationId]
          : (await activeCoolifyIntegrations(projectId)).map((r) => r.id),
      });
      // the head moves between a cut and the agent's deploy: the declared gate is read again at the
      // commit the deploy would put on production (ISS-809), waiting for a check seconds old (ISS-841)
      const declared = await resolveReleaseDeclaration(projectId);
      if (declared?.kind === 'gated')
        await assertDeclaredGate(projectId, gateAtProduction(declared), { wait: true });
    }
    // ISS-1279 — the release path, and the only caller that takes the deploy lock: a release
    // reaching an environment another is mid-deploy to is refused rather than queued.
    return shape(
      await tryDispatchCoolifyRelease({
        projectId,
        issueId: null,
        runId: input.pipelineRunId,
        integrationId: input.integrationId ?? null,
        allowLive: true,
        takeEnvironmentLock: true,
        ...ask,
      }),
    );
  }

  if (input.issueId) {
    const runId = await resolveLatestIssueRunId(input.issueId);
    if (!runId) {
      const row = resolveIntegrationRow(await activeCoolifyIntegrations(projectId), input);
      if (!row) {
        throw refuseCoolify(
          'COOLIFY_INTEGRATION_UNRESOLVED',
          `issue ${input.issueId} has no run and the project has no active Coolify deploy binding to deploy by: declare one as an environment's deployment binding (GET then PUT /api/projects/${projectId}/config)`,
          '/integrationId',
        );
      }
      if (await deployReachesProduction(projectId, row.id, input.targetLabels)) {
        throw refuseRelease(
          'RELEASE_RUN_NOT_OPEN',
          `issue ${input.issueId} has no run, and binding ${row.id} reaches production, which deploys only under an open release run and its approval: pass pipelineRunId of the open release-batch run (never issueId); a non-production binding deploys by integrationId with no run`,
          '/issueId',
        );
      }
      return shape(
        await dispatchCoolifyDeployDirect({
          projectId,
          integrationId: row.id,
          ...targetLabels,
          ...ask,
        }),
      );
    }
    const allowLive = await isIssueAtReleaseStage(input.issueId);
    const gate = allowLive ? await gateOf(projectId, 'release_approval') : null;
    if (gate?.mode === 'enforce') throw refuseApprovalRequired(projectId, null, gate);
    return shape(
      await tryDispatchCoolifyRelease({
        projectId,
        issueId: input.issueId,
        runId,
        integrationId: input.integrationId ?? null,
        allowLive,
        ...targetLabels,
        ...ask,
      }),
    );
  }

  const row = resolveIntegrationRow(await activeCoolifyIntegrations(projectId), input);
  if (!row) {
    return {
      dispatched: false,
      pendingHumanConfirm: false,
      integrationIds: [],
      reason: 'no-integration',
    };
  }
  // a binding reaching production is a production act whether or not production deploys on land: with
  // no release run behind this call there is no approval it could hold, so a project that requires
  // one refuses it here, by the rule the finish holds (ISS-1506)
  if (await bindingReachesProduction(projectId, row, input.targetLabels)) {
    const gate = await gateOf(projectId, 'release_approval');
    if (gate.mode === 'enforce') throw refuseApprovalRequired(projectId, null, gate);
  }
  return shape(
    await dispatchCoolifyDeployDirect({
      projectId,
      integrationId: row.id,
      ...targetLabels,
      ...ask,
    }),
  );
}

/**
 * One row PER TARGET (backend / frontend / …) so an operator can see each app
 * of a multi-target integration independently. A binding with no targets is
 * refused by name: the write schema never lets one in.
 */
export async function coolifyDeliveryStatus(input: {
  projectId: string;
  integrationId?: string | undefined;
}) {
  const rows = await activeCoolifyIntegrations(input.projectId);
  const scoped = input.integrationId ? rows.filter((r) => r.id === input.integrationId) : rows;
  const deliveries = (
    await Promise.all(
      scoped.map(async (row) => {
        const targets = (row.config as CoolifyConfig | null)?.targets ?? [];
        const base = { integrationId: row.id, environment: row.environment };
        const breakerOpen = row.breakerOpenedAt !== null;
        if (targets.length === 0) {
          throw refuseCoolify(
            'COOLIFY_TARGET_UNRESOLVED',
            `coolify binding ${row.id} has no deploy targets; coolifyConfigSchema requires at least one on every write, so a row without any was stored outside it`,
          );
        }
        return Promise.all(
          targets.map(async (t) => {
            const last = await findLastOutboundForTarget(row.id, t.id);
            const response = (last?.response ?? null) as { deployment_uuid?: string } | null;
            return {
              ...base,
              targetId: t.id,
              targetLabel: t.label,
              deploymentUuid: response?.deployment_uuid ?? null,
              status: last?.status ?? null,
              breakerOpen,
              createdAt: last?.createdAt ?? null,
            };
          }),
        );
      }),
    )
  ).flat();
  return { deliveries, breakers: await openDeployBreakers(input.projectId) };
}

async function resolveLatestIssueRunId(issueId: string): Promise<string | null> {
  const [run] = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.issueId, issueId), eq(pipelineRuns.kind, 'issue')))
    .orderBy(desc(pipelineRuns.createdAt))
    .limit(1);
  return run?.id ?? null;
}

/**
 * Whether an issue has reached the post-release stage (`awaiting_release`/`closed`) —
 * the only statuses where an agent-driven Coolify deploy is
 * allowed to touch a prod integration. Every pre-release status returns
 * `false`, so a mid-pipeline deploy (code/fix/testing) is staging-only.
 */
async function isIssueAtReleaseStage(issueId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: issues.status })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  return row?.status === 'awaiting_release' || row?.status === 'closed';
}
