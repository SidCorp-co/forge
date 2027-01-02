// The Coolify door of the server catalogue (ISS-1847, REQ-126): the one way a master reaches a
// Coolify machine's API through Forge. Every call is passed only for an application that is one of
// THIS project's own (the resource uuids of its active Coolify deploy bindings); another project's
// application is refused by name with the project that owns it, and a route outside the passed set is
// refused naming the set. A read runs at once; a write `orderReach` holds for approval is not passed
// here. The door holds the project's Coolify credential inside core only: the answer is typed, so a
// secret value of an application (env values, build log secrets) never comes back.

import {
  type ServerCoolifyCall,
  type ServerCoolifyResponse,
  type ServerEnvironment,
  serverActionsOf,
} from '@forge/contracts/servers';
import { tierOfResource } from '@forge/contracts/tiers';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { integrationBindings } from '../db/schema-project-config.js';
import { projects } from '../db/schema-projects.js';
import { serverCommands } from '../db/schema-servers.js';
import {
  buildClient,
  CoolifyApiError,
  type CoolifyConfig,
  type CoolifySecrets,
  fetchCoolifyRuntimeLogs,
  summarizeApplication,
} from '../integrations/deploy/index.js';
import { buildContextFromBinding } from '../integrations/index.js';
import type { Refusal } from '../lib/refusal.js';
import { readTierFacts, recordAgentAct, tierDecisionFrom } from '../project-config/index.js';
import { activeCoolifyIntegrations } from '../release-batch/index.js';
import { orderReach } from './approval.js';
import type { CommandActor } from './commands.js';
import { resolveServer, type ServerOutcome } from './service.js';

const refusal = (code: Refusal['code'], path: string, detail: string): Refusal => ({
  code,
  path,
  detail,
});

const PASSED = [
  'GET /applications',
  'GET /applications/<uuid>',
  'GET /applications/<uuid>/logs',
  'GET /applications/<uuid>/envs (names only)',
  'POST /applications/<uuid>/restart (where no approval is needed)',
  'GET /deployments/applications/<uuid>',
  'POST /deploy?uuid=<uuid> (where no approval is needed)',
];

type Parsed =
  | { route: 'list' }
  | { route: 'app' | 'logs' | 'envs' | 'restart' | 'deployments'; uuids: string[] }
  | { route: 'deploy'; uuids: string[]; force: boolean };

/** Which passed route a call is, and the application uuids it names; null for a route outside the set. */
export function parseCall(call: ServerCoolifyCall): Parsed | null {
  const path = call.path.replace(/^\/api\/v1/, '').replace(/\/+$/, '');
  const q = call.query ?? {};
  const only = (allowed: string[]) => Object.keys(q).every((k) => allowed.includes(k));
  if (call.method === 'GET' && path === '/applications') return only([]) ? { route: 'list' } : null;
  const app = /^\/applications\/([A-Za-z0-9_-]{4,80})(\/logs|\/envs|\/restart)?$/.exec(path);
  if (app?.[1]) {
    const uuids = [app[1]];
    if (call.method === 'GET' && !app[2]) return only([]) ? { route: 'app', uuids } : null;
    if (call.method === 'GET' && app[2] === '/logs') {
      return only(['lines']) ? { route: 'logs', uuids } : null;
    }
    if (call.method === 'GET' && app[2] === '/envs')
      return only([]) ? { route: 'envs', uuids } : null;
    if (call.method === 'POST' && app[2] === '/restart') {
      return only([]) ? { route: 'restart', uuids } : null;
    }
    return null;
  }
  const dep = /^\/deployments\/applications\/([A-Za-z0-9_-]{4,80})$/.exec(path);
  if (call.method === 'GET' && dep?.[1]) {
    return only(['skip', 'take']) ? { route: 'deployments', uuids: [dep[1]] } : null;
  }
  if (call.method === 'POST' && path === '/deploy' && only(['uuid', 'force'])) {
    const uuids = (q.uuid ?? '')
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    return uuids.length ? { route: 'deploy', uuids, force: q.force === 'true' } : null;
  }
  return null;
}

/** The project that owns an application uuid, as its Coolify deploy binding names it; null where none does. */
async function ownerSlug(uuid: string): Promise<string | null> {
  const [row] = await db
    .select({ slug: projects.slug })
    .from(integrationBindings)
    .innerJoin(projects, eq(projects.id, integrationBindings.projectId))
    .where(
      and(
        eq(integrationBindings.provider, 'coolify'),
        eq(integrationBindings.active, true),
        sql`${integrationBindings.config} -> 'targets' @> ${JSON.stringify([{ resourceUuid: uuid }])}::jsonb`,
      ),
    )
    .limit(1);
  return row?.slug ?? null;
}

async function ledger(
  projectId: string,
  server: { id: string; name: string; environment: ServerEnvironment },
  action: 'restart' | 'deploy',
  actor: CommandActor,
  uuids: string[],
  ok: boolean,
  result: string,
  now: Date,
) {
  await db.insert(serverCommands).values({
    projectId,
    serverId: server.id,
    serverName: server.name,
    environment: server.environment,
    action,
    params: { via: 'coolify-door', applications: uuids },
    state: ok ? 'succeeded' : 'failed',
    mode: 'immediate',
    actorId: actor.id,
    actorAgency: actor.agency,
    result,
    decidedAt: now,
    finishedAt: now,
  });
}

async function deploymentsOf(
  client: ReturnType<typeof buildClient>,
  uuid: string,
  query: Record<string, string> | undefined,
) {
  const skip = Number(query?.skip ?? 0);
  const take = Number(query?.take ?? 10);
  const res = await client.listApplicationDeployments(uuid, {
    skip: Number.isInteger(skip) && skip >= 0 ? skip : 0,
    take: Number.isInteger(take) && take >= 1 && take <= 50 ? take : 10,
  });
  return {
    deployments: (res.deployments ?? []).map((d) => ({
      deploymentUuid: d.deployment_uuid ?? null,
      status: d.status ?? null,
      commit: d.commit ?? null,
      createdAt: d.created_at ?? null,
    })),
  };
}

async function writeFault(
  projectId: string,
  server: { name: string; environment: ServerEnvironment },
  service: { name: string; environment: ServerEnvironment | null },
  action: 'restart' | 'deploy',
): Promise<Refusal | null> {
  const facts = await readTierFacts(projectId);
  const resource = {
    kind: 'server' as const,
    name: server.name,
    serverEnvironment: server.environment,
  };
  const { tier } = tierOfResource(resource, facts);
  const entry = serverActionsOf('coolify', server.environment, facts.allows[tier]).find(
    (a) => a.action === action,
  );
  if (!entry) throw new Error(`a coolify machine offers no ${action}`);
  const reached = orderReach(
    facts,
    tierDecisionFrom(facts, resource, 'write'),
    entry,
    service.environment,
    server.environment,
  );
  if ('refusal' in reached) return reached.refusal;
  if (!reached.entry.needsApproval) return null;
  return refusal(
    'SERVER_COOLIFY_WRITE_NOT_PASSED',
    '/path',
    `a ${action} of service ${service.name} (${service.environment ?? 'unknown'}) on ${server.name} (${server.environment}) is held by the project's tier policy for an approver and is not passed here; order it with POST /api/projects/<id>/servers/commands (action ${action}), then ask an approver in the room for their word`,
  );
}

/** One Coolify call for the project's own applications, or a refusal naming what is wrong. */
export async function callCoolify(
  projectId: string,
  serverName: string,
  actor: CommandActor,
  call: ServerCoolifyCall,
  now: Date = new Date(),
): Promise<ServerOutcome<ServerCoolifyResponse>> {
  const found = await resolveServer(projectId, serverName);
  if (!found.ok) return found;
  const { server } = found;
  const fail = (r: Refusal): { ok: false; refusals: Refusal[] } => ({ ok: false, refusals: [r] });
  if (server.kind !== 'coolify') {
    return fail(
      refusal(
        'SERVER_COOLIFY_NO_CONNECTION',
        '/server',
        `server ${server.name} is a ${server.kind} machine, not a Coolify one; this door passes calls to a Coolify machine's API only`,
      ),
    );
  }
  const parsed = parseCall(call);
  if (!parsed) {
    return fail(
      refusal(
        'SERVER_COOLIFY_ROUTE_NOT_PASSED',
        '/path',
        `${call.method} ${call.path} is not a call this door passes (or carries a query it does not pass); it passes ${PASSED.join('; ')}`,
      ),
    );
  }
  const rows = await activeCoolifyIntegrations(projectId);
  const row = rows.length === 1 ? rows[0] : rows.find((r) => r.environment === server.environment);
  if (!row) {
    return fail(
      refusal(
        'SERVER_COOLIFY_NO_CONNECTION',
        '/server',
        rows.length === 0
          ? `project has no active Coolify deploy binding, so there is no connection and no application of its own to pass a call for; bind Coolify to the project first`
          : `project has ${rows.length} Coolify deploy bindings and none is for its ${server.environment} environment; the binding's environment names which one this machine uses`,
      ),
    );
  }
  const own = ((row.config as CoolifyConfig | null)?.targets ?? []).map((t) => t.resourceUuid);
  if (parsed.route !== 'list') {
    for (const uuid of parsed.uuids) {
      if (own.includes(uuid)) continue;
      const owner = await ownerSlug(uuid);
      return fail(
        refusal(
          'SERVER_COOLIFY_APP_OF_OTHER_PROJECT',
          '/path',
          owner
            ? `application ${uuid} belongs to project ${owner}, not this one; this door passes calls only for this project's own applications (${own.join(', ') || 'none declared'})`
            : `application ${uuid} is not one of this project's applications (${own.join(', ') || 'none declared'}); this door passes calls only for them, never for an application the project's binding does not name`,
        ),
      );
    }
  }
  const writes = parsed.route === 'restart' || parsed.route === 'deploy';
  if (parsed.route === 'restart' || parsed.route === 'deploy') {
    const held = await writeFault(projectId, server, found.service, parsed.route);
    if (held) return fail(held);
    await recordAgentAct({
      projectId,
      agency: actor.agency,
      userId: actor.id,
      resource: { kind: 'server', name: server.name, serverEnvironment: server.environment },
      act: 'write',
      door: `server.coolify.${parsed.route}`,
      detail: { service: found.service.name },
    });
  }
  const client = buildClient(buildContextFromBinding<CoolifyConfig, CoolifySecrets>(row.pair));
  try {
    switch (parsed.route) {
      case 'list': {
        const apps = (await client.listApplications()).filter((a) => own.includes(a.uuid));
        return { ok: true, status: 200, body: { applications: apps.map(summarizeApplication) } };
      }
      case 'app':
        return {
          ok: true,
          status: 200,
          body: summarizeApplication(await client.getApplication(parsed.uuids[0] as string)),
        };
      case 'logs': {
        const lines = call.query?.lines ? Number(call.query.lines) : undefined;
        if (lines !== undefined && !(Number.isInteger(lines) && lines >= 1 && lines <= 1000)) {
          return fail(
            refusal(
              'SERVER_COOLIFY_ROUTE_NOT_PASSED',
              '/query/lines',
              'lines is a whole number from 1 to 1000',
            ),
          );
        }
        return {
          ok: true,
          status: 200,
          body: await fetchCoolifyRuntimeLogs(row.pair, parsed.uuids[0] as string, lines),
        };
      }
      case 'envs':
        return {
          ok: true,
          status: 200,
          body: {
            envs: (await client.listApplicationEnvKeys(parsed.uuids[0] as string)).map((e) => ({
              key: e.key,
              preview: e.isPreview,
              empty: e.empty,
            })),
          },
        };
      case 'deployments':
        return {
          ok: true,
          status: 200,
          body: await deploymentsOf(client, parsed.uuids[0] as string, call.query),
        };
      case 'restart': {
        const uuid = parsed.uuids[0] as string;
        const res = await client.restartApplication(uuid);
        await ledger(
          projectId,
          server,
          'restart',
          actor,
          parsed.uuids,
          true,
          `restart sent: ${res.message ?? 'accepted'}`,
          now,
        );
        return { ok: true, status: 200, body: { message: res.message ?? 'restart sent' } };
      }
      case 'deploy': {
        let sent = 0;
        for (const uuid of parsed.uuids) {
          await client.deploy({ resourceUuid: uuid, force: parsed.force });
          sent += 1;
        }
        await ledger(
          projectId,
          server,
          'deploy',
          actor,
          parsed.uuids,
          true,
          `deploy sent for ${sent} application${sent === 1 ? '' : 's'}`,
          now,
        );
        return { ok: true, status: 200, body: { deployed: parsed.uuids } };
      }
    }
  } catch (err) {
    if (err instanceof CoolifyApiError) {
      if (writes && (parsed.route === 'restart' || parsed.route === 'deploy')) {
        await ledger(
          projectId,
          server,
          parsed.route,
          actor,
          parsed.uuids,
          false,
          `Coolify answered HTTP ${err.status}`,
          now,
        );
      }
      return {
        ok: true,
        status: err.status,
        body: { error: `Coolify answered HTTP ${err.status} to ${err.route ?? 'the call'}` },
      };
    }
    throw err;
  }
}
