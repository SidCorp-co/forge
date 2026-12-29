/**
 * ISS-2362 (REQ-162): a project with no deploy binding gets its Coolify application created on a
 * server its organisation holds, and bound to it, at its master's ask. The server is one an active
 * Coolify connection of the project's organisation sees; the application is created through the
 * Coolify client every other Coolify door uses, and bound through the binding door
 * (`project-config:writeBindings`), so the env, deploy and log doors take it at once. The act takes
 * project.admin, which the project's placed master holds outside strict (`requireMasterAct`):
 * another project's master, a run and a plain member are refused by name. No server held is refused
 * naming who adds one.
 */

import { randomUUID } from 'node:crypto';
import { SCHEMA_BASE } from '@forge/contracts/project-config';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  type CoolifyApplicationCreate,
  CoolifyClient,
  type CoolifyConfig,
  type CoolifyNamed,
  type CoolifySecrets,
  credentialFromSecrets,
} from '../integrations/deploy/index.js';
import {
  decryptConnectionSecrets,
  type IntegrationConnectionRow,
  listActiveOrgConnections,
} from '../integrations/index.js';
import { loadProjectAccess } from '../lib/authz.js';
import { peopleOf } from '../lib/people.js';
import type { AuthVars } from '../middleware/auth.js';
import { zValidator } from '../middleware/zod-validator.js';
import { orgAdminIds } from '../orgs/index.js';
import { requireMasterAct, requiresOnParam } from '../permissions/index.js';
import { readGateProfile, writeBindings } from '../project-config/index.js';
import { projectOrgHead } from '../projects/index.js';
import { activeCoolifyIntegrations, refuseCoolify } from '../release-batch/index.js';

type Routes = Hono<{ Variables: AuthVars }>;
type Answer = (c: Context, run: () => Promise<unknown>) => Promise<Response>;

const ACT = 'creating the project’s Coolify application';
const ENV_DOOR = 'GET/PUT /api/projects/:projectId/integrations/coolify/env';
const DEPLOY_DOOR = 'POST /api/projects/:projectId/integrations/coolify/deploy';

const gitSource = {
  repository: z.string().min(1).max(500),
  branch: z.string().min(1).max(200),
  buildPack: z.enum(['nixpacks', 'static', 'dockerfile', 'dockercompose']),
};

export const createApplicationBodySchema = z
  .object({
    /** The server's name or uuid in Coolify; may be left out where the organisation holds one. */
    server: z.string().min(1).max(200).optional(),
    name: z.string().min(1).max(100),
    /** The label the binding names the application by; `primary` unless said. */
    label: z.string().min(1).max(100).optional(),
    portsExposes: z.string().regex(/^\d{1,5}(,\d{1,5})*$/, 'ports are numbers joined by commas'),
    /** The Coolify project to create it in; else the one named as this project's slug, made if absent. */
    coolifyProjectUuid: z.string().min(1).max(100).optional(),
    environmentName: z.string().min(1).max(100).optional(),
    source: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('git'), ...gitSource }).strict(),
      z
        .object({ kind: z.literal('github-app'), githubAppUuid: z.string().min(1).max(100) })
        .extend(gitSource)
        .strict(),
      z
        .object({
          kind: z.literal('image'),
          image: z.string().min(1).max(300),
          tag: z.string().min(1).max(128).optional(),
        })
        .strict(),
    ]),
  })
  .strict();

type Body = z.infer<typeof createApplicationBodySchema>;

interface HeldServer {
  connection: IntegrationConnectionRow;
  client: CoolifyClient;
  server: CoolifyNamed;
}

const clientOf = (connection: IntegrationConnectionRow): CoolifyClient | null => {
  const config = (connection.config ?? {}) as Partial<CoolifyConfig>;
  const secrets = decryptConnectionSecrets<CoolifySecrets>(connection);
  if (!config.baseUrl || !secrets.apiToken) return null;
  return new CoolifyClient(credentialFromSecrets(config as CoolifyConfig, secrets));
};

/** The refusal for an organisation that holds no server, naming who adds one and how. */
async function noServerHeld(orgId: string, why: string): Promise<ReturnType<typeof refuseCoolify>> {
  const people = await peopleOf(await orgAdminIds(orgId));
  const admins = [...people.values()]
    .filter((p) => p.kind !== 'agent')
    .map((p) => p.name)
    .sort();
  const who = admins.length
    ? `an owner or admin of the organisation adds one: ${admins.join(', ')}`
    : 'an owner or admin of the organisation adds one, and it has none';
  return refuseCoolify(
    'COOLIFY_NO_SERVER_HELD',
    `Forge holds no server for this project's organisation: ${why}. Nothing was created; ${who}, as a Coolify connection the organisation owns (POST /api/integration-connections with provider coolify and its orgId), then ask again`,
    '/server',
  );
}

async function serversHeld(orgId: string): Promise<HeldServer[]> {
  const connections = await listActiveOrgConnections(orgId, 'coolify');
  if (connections.length === 0) {
    throw await noServerHeld(orgId, 'the organisation owns no active Coolify connection');
  }
  const held: HeldServer[] = [];
  for (const connection of connections) {
    const client = clientOf(connection);
    if (!client) continue;
    for (const server of await client.listServers()) held.push({ connection, client, server });
  }
  if (held.length === 0) {
    throw await noServerHeld(
      orgId,
      `its Coolify connection${connections.length === 1 ? '' : 's'} hold${connections.length === 1 ? 's' : ''} no base URL and token, or see${connections.length === 1 ? 's' : ''} no server`,
    );
  }
  return held;
}

function pickServer(held: HeldServer[], asked: string | undefined): HeldServer {
  const names = held.map((h) => h.server.name).join(', ');
  if (asked === undefined) {
    if (held.length === 1) return held[0] as HeldServer;
    throw refuseCoolify(
      'COOLIFY_SERVER_UNRESOLVED',
      `the organisation holds ${held.length} servers; name one in \`server\`: ${names}`,
      '/server',
    );
  }
  const want = asked.toLowerCase();
  const found = held.filter((h) => h.server.uuid === asked || h.server.name.toLowerCase() === want);
  if (found.length === 1) return found[0] as HeldServer;
  throw refuseCoolify(
    'COOLIFY_SERVER_UNRESOLVED',
    found.length === 0
      ? `server "${asked}" is none the organisation holds; it holds ${names}`
      : `server "${asked}" names ${found.length} servers of the organisation's connections; name it by uuid`,
    '/server',
  );
}

async function coolifyProjectFor(client: CoolifyClient, slug: string, body: Body): Promise<string> {
  if (body.coolifyProjectUuid) return body.coolifyProjectUuid;
  const named = (await client.listProjects()).find((p) => p.name === slug);
  return named ? named.uuid : (await client.createProject(slug)).uuid;
}

function createBody(body: Body, projectUuid: string, serverUuid: string): CoolifyApplicationCreate {
  const base = {
    project_uuid: projectUuid,
    server_uuid: serverUuid,
    environment_name: body.environmentName ?? 'production',
    name: body.name,
    ports_exposes: body.portsExposes,
    instant_deploy: false as const,
  };
  const s = body.source;
  if (s.kind === 'image') {
    return {
      ...base,
      kind: 'dockerimage',
      docker_registry_image_name: s.image,
      docker_registry_image_tag: s.tag ?? 'latest',
    };
  }
  const git = { git_repository: s.repository, git_branch: s.branch, build_pack: s.buildPack };
  return s.kind === 'git'
    ? { ...base, kind: 'public', ...git }
    : { ...base, kind: 'private-github-app', github_app_uuid: s.githubAppUuid, ...git };
}

/** Create the application on a server the organisation holds and bind it to the project. */
export async function createCoolifyApplication(input: {
  projectId: string;
  userId: string;
  agency: 'human' | 'agent';
  body: Body;
}) {
  const { projectId, userId, body } = input;
  const access = await loadProjectAccess(projectId, userId);
  requireMasterAct(
    access,
    'project.admin',
    { agency: input.agency, profile: await readGateProfile(projectId) },
    ACT,
  );
  const bound = await activeCoolifyIntegrations(projectId);
  if (bound.length > 0) {
    throw refuseCoolify(
      'COOLIFY_BINDING_HELD',
      `this project already has a Coolify deploy binding (${bound.map((b) => b.id).join(', ')}); nothing was created. Use its applications through ${ENV_DOOR} and ${DEPLOY_DOOR}, or add one to that binding's targets`,
    );
  }
  const head = await projectOrgHead(projectId);
  if (!head) throw new Error(`project ${projectId} has no organisation`);
  const held = pickServer(await serversHeld(head.orgId), body.server);
  const coolifyProject = await coolifyProjectFor(held.client, head.slug, body);
  const { uuid } = await held.client.createApplication(
    createBody(body, coolifyProject, held.server.uuid),
  );

  const bindingId = randomUUID();
  const label = body.label ?? 'primary';
  const outcome = await writeBindings({
    userId,
    orgConnectionByForge: held.connection.id,
    items: [
      {
        projectId,
        bindingId,
        baseRevision: null,
        raw: {
          $schema: `${SCHEMA_BASE}/binding-v1.json`,
          version: 1,
          id: bindingId,
          role: 'deploy',
          connection: held.connection.id,
          active: true,
          target: { provider: 'coolify', applications: [{ label, resourceUuid: uuid }] },
        },
      },
    ],
  });
  if (!outcome.ok) {
    throw refuseCoolify(
      'COOLIFY_APPLICATION_NOT_BOUND',
      `Coolify created application ${uuid} on server ${held.server.name}, and Forge could not bind it: ${outcome.refusals.map((r) => `${r.code} ${r.detail.replace(/\.+$/, '')}`).join('; ')}. Bind it once that is fixed, or remove it in Coolify`,
    );
  }
  return {
    application: {
      uuid,
      name: body.name,
      server: held.server.name,
      coolifyProject,
      label,
    },
    binding: { id: bindingId, connection: held.connection.id, revision: outcome.held[0]?.revision },
    next: `the application is this project's deploy target now: set its variables with ${ENV_DOOR}/<KEY> and deploy it with ${DEPLOY_DOOR}`,
  };
}

export function registerCoolifyCreateRoute(routes: Routes, answer: Answer): void {
  routes.post(
    '/:projectId/integrations/coolify/create-application',
    requiresOnParam('project.read', 'projectId'),
    zValidator('json', createApplicationBodySchema),
    (c) =>
      answer(c, () =>
        createCoolifyApplication({
          projectId: c.req.param('projectId'),
          userId: c.get('userId'),
          agency: c.get('agency') === 'agent' ? 'agent' : 'human',
          body: c.req.valid('json'),
        }),
      ),
  );
}
