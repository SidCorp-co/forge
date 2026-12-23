// The typed reads of a project's own store (ISS-1847, REQ-126 BC-10): a room's agent or a project's
// master asks for a site's status, a site's orders or the system-alerts log and is answered in the
// call. A read is an order like any other (`orderCommand`: the project's own service, its tier's
// policy, one history row), so nothing here reaches a database: the infra agent holds the one SELECT
// each name stands for, and runs it read-only as the app the project already owns.

import type {
  ServerDataRead,
  ServerDataReadRequest,
  ServerDataReadView,
} from '@forge/contracts/server-data-reads';
import { serverActionsOf } from '@forge/contracts/servers';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { listProjectHeads } from '../projects/index.js';
import { REPLY_WAIT_MS, repliedRow } from './command-wait.js';
import { type CommandActor, orderCommand } from './commands.js';
import { dataReadFault } from './data-read-shape.js';
import { serversOfProject } from './read.js';
import { withheldFailure, withheldText } from './report-shapes.js';
import type { ServerOutcome } from './service.js';

/** The one service of the project the read is for: the named one, or its only one on a machine that takes data reads. */
async function placeOf(
  projectId: string,
  request: ServerDataReadRequest,
): Promise<{ refusal: Refusal } | { server: string; service: string | undefined }> {
  if (request.server) return { server: request.server, service: request.service };
  const places = (await serversOfProject(projectId))
    .filter((m) => serverActionsOf(m.kind, m.environment).some((a) => a.action === 'data_read'))
    .flatMap((m) =>
      m.services
        .filter((v) => v.projectId === projectId)
        .map((v) => ({ server: m.name, service: v.name })),
    )
    .filter((p) => request.service === undefined || p.service === request.service);
  const [only, ...rest] = places;
  const [head] = await listProjectHeads([projectId]);
  const slug = head?.slug ?? projectId;
  if (!only) {
    return {
      refusal: {
        code: 'SERVER_SERVICE_UNKNOWN',
        path: '/service',
        detail: `project ${slug} has no service${request.service ? ` named ${request.service}` : ''} on a machine that takes data reads; GET /api/projects/<id>/servers lists its machines and services`,
      },
    };
  }
  if (rest.length > 0) {
    return {
      refusal: {
        code: 'SERVER_SERVICE_REQUIRED',
        path: '/service',
        detail: `project ${slug} has ${places.length} services to read (${places.map((p) => `${p.service} on ${p.server}`).join(', ')}); name the one in \`service\``,
      },
    };
  }
  return only;
}

/** One typed read of the project's store, waited for: its rows as the agent reported them, or why there are none. */
export async function readServerData(
  projectId: string,
  actor: CommandActor,
  request: ServerDataReadRequest,
  waitMs: number = REPLY_WAIT_MS,
): Promise<ServerOutcome<{ data: ServerDataReadView }>> {
  const { read, site, state, limit } = request;
  const params = Object.fromEntries(
    Object.entries({ read, site, state, limit }).filter(([, v]) => v !== undefined),
  );
  const fault = dataReadFault('data_read', params);
  if (fault) return { ok: false, refusals: [fault] };
  const place = await placeOf(projectId, request);
  if ('refusal' in place) return { ok: false, refusals: [place.refusal] };
  const ordered = await orderCommand(projectId, actor, {
    server: place.server,
    ...(place.service ? { service: place.service } : {}),
    action: 'data_read',
    params,
  });
  if (!ordered.ok) return ordered;
  const [queued] = await db
    .select()
    .from(serverCommands)
    .where(eq(serverCommands.id, ordered.command.id));
  if (!queued) throw new Error('an ordered data read has no row');
  const row = await repliedRow(queued, waitMs);
  const at = { kind: 'k8s', action: row.action, field: 'result' };
  return {
    ok: true,
    data: {
      commandId: row.id,
      read: read as ServerDataRead,
      server: row.serverName,
      service: row.serviceName ?? '',
      state: row.state,
      result:
        row.result === null
          ? null
          : (row.state === 'failed' ? withheldFailure : withheldText)(row.result, at),
      finishedAt: row.finishedAt?.toISOString() ?? null,
    },
  };
}
