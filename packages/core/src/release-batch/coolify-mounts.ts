// REQ-167: a bound app's file mounts, read as path, size and digest and one replaced; the content
// goes only to Coolify, never to an answer, audit row or log line. The route holds deploys.run.

import { createHash, randomUUID } from 'node:crypto';
import {
  buildClient,
  CoolifyApiError,
  type CoolifyConfig,
  type CoolifySecrets,
  type CoolifyTarget,
} from '../integrations/deploy/index.js';
import { buildContextFromBinding, recordDelivery, updateDelivery } from '../integrations/index.js';
import { requireAgentTier } from '../project-config/index.js';
import { type CoolifyIntegrationRow, refuseCoolify, runCoolifyDeploy } from './coolify-commands.js';
import { requireIntegration, requireTarget } from './coolify-controls.js';
import { COOLIFY_TIER_GRANTORS, COOLIFY_UNNAMED } from './coolify-env.js';

interface MountScope {
  projectId: string;
  integrationId?: string | undefined;
  resourceUuid?: string | undefined;
}

interface MountWriteInput extends MountScope {
  mountPath: string;
  content: string;
  actorId: string | null;
  agency?: string | undefined;
  redeploy?: boolean | undefined;
}

export function measure(content: string): { size: number; sha256: string } {
  return {
    size: Buffer.byteLength(content, 'utf8'),
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
  };
}

async function scoped(input: MountScope) {
  const row = await requireIntegration(input);
  const target = requireTarget(row, input.resourceUuid);
  const client = buildClient(buildContextFromBinding<CoolifyConfig, CoolifySecrets>(row.pair));
  return { row, target, client };
}

const where = (row: CoolifyIntegrationRow, target: CoolifyTarget) => ({
  integrationId: row.id,
  resourceUuid: target.resourceUuid,
  targetLabel: target.label,
});

export async function listCoolifyMounts(input: MountScope) {
  const { row, target, client } = await scoped(input);
  const mounts = await client.listApplicationFileMounts(target.resourceUuid);
  return {
    ...where(row, target),
    mounts: mounts.map((m) => ({
      mountPath: m.mountPath,
      isDirectory: m.isDirectory,
      ...(m.isDirectory || m.content === null ? { size: null, sha256: null } : measure(m.content)),
    })),
  };
}

export async function writeCoolifyMount(input: MountWriteInput) {
  const { row, target, client } = await scoped(input);
  await requireAgentTier(
    input.projectId,
    input.agency ?? 'unknown',
    { kind: 'environment', name: row.environment, unnamed: COOLIFY_UNNAMED },
    'configure',
    COOLIFY_TIER_GRANTORS,
    undefined,
    'coolify.file-mount.write',
  );
  const mounts = await client.listApplicationFileMounts(target.resourceUuid);
  const mount = mounts.find((m) => m.mountPath === input.mountPath);
  if (!mount || mount.isDirectory) {
    const files = mounts.filter((m) => !m.isDirectory).map((m) => m.mountPath);
    throw refuseCoolify(
      'COOLIFY_MOUNT_UNKNOWN',
      `application ${target.label} (${target.resourceUuid}) ${mount ? `mounts ${input.mountPath} as a directory, whose files this door does not write` : `holds no file mount at ${input.mountPath}`}, so nothing was written or created; its file mounts: ${files.join(', ') || 'none'}`,
      '/mountPath',
    );
  }
  const sent = measure(input.content);
  const deliveryId = await recordDelivery({
    bindingId: row.id,
    direction: 'outbound',
    eventName: 'deploy.mount.updated',
    payload: {
      mountPath: mount.mountPath,
      ...sent,
      targetId: target.id,
      targetLabel: target.label,
      resourceUuid: target.resourceUuid,
      actorId: input.actorId,
      runId: null,
      environment: row.environment,
    },
    requestId: `mount:${row.id}:${Date.now()}-${randomUUID().slice(0, 8)}`,
    status: 'pending',
  });
  const started = Date.now();
  try {
    await client.writeApplicationFileMount(target.resourceUuid, mount.uuid, input.content);
  } catch (err) {
    await updateDelivery(deliveryId, {
      status: 'failed',
      errorMessage:
        err instanceof CoolifyApiError
          ? `Coolify answered HTTP ${err.status} to ${err.route ?? 'the mount write'}`
          : 'the mount write to Coolify failed before an answer',
      durationMs: Date.now() - started,
      completedAt: new Date(),
    });
    throw cannotWrite(row, err) ?? err;
  }
  await updateDelivery(deliveryId, {
    status: 'ok',
    response: { mountPath: mount.mountPath, ...sent },
    durationMs: Date.now() - started,
    completedAt: new Date(),
  });
  return {
    ...where(row, target),
    mountPath: mount.mountPath,
    action: 'updated' as const,
    ...sent,
    redeploy: input.redeploy
      ? await runCoolifyDeploy({
          projectId: input.projectId,
          integrationId: row.id,
          targetLabels: [target.label],
          redeploy: true,
        })
      : null,
  };
}

function cannotWrite(row: CoolifyIntegrationRow, err: unknown) {
  if (!(err instanceof CoolifyApiError) || err.status !== 403) return null;
  return refuseCoolify(
    'COOLIFY_TOKEN_CANNOT_WRITE',
    `the Coolify token on connection ${row.pair.connection.id} cannot change a file mount's content, which ${err.route ?? 'the storage update'} needs api.ability:deploy for: widen that token's abilities in Coolify, or put a deploy-capable token on the connection (PATCH /api/integration-connections/${row.pair.connection.id} with secrets)`,
  );
}
