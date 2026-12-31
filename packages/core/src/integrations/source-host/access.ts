// What a project already has for reaching its repository: its source binding, the connections of its
// organization that reach the repository's account, and who holds project.admin (ISS-2394). Recorded
// rows only, so a refusal, a prompt and the capability check can all say it.

import { repositoryIdentity } from '@forge/contracts/git-repository';
import { projectOrgOf } from '../../lib/authz.js';
import {
  type AdminHolder,
  effectiveConfig,
  forgeReads,
  getIntegration,
  holdersSaid,
  listBindingsForConnection,
  listBindingsForProject,
  listConnectionsOfOrg,
} from '../index.js';

export interface SourceBound {
  bindingId: string;
  connectionId: string;
  provider: string;
  host: string;
  active: boolean;
  agentAccess: string;
}

export interface CoveringConnection {
  connectionId: string;
  provider: string;
  name: string;
  evidence: string;
}

export interface SourceAccess {
  projectId: string;
  /** `source.git.repository` as declared, or null. */
  repository: string | null;
  bound: SourceBound[];
  covering: CoveringConnection[];
  /** project.admin holders, agents first and the organization's owners last. */
  admins: AdminHolder[];
}

const factoryOf = (provider: string) => getIntegration(provider)?.sourceHost;

export async function coveringConnections(
  projectId: string,
  repository: string | null,
): Promise<CoveringConnection[]> {
  const identity = repository ? repositoryIdentity(repository) : null;
  const orgId = identity ? await projectOrgOf(projectId) : null;
  if (!identity || !orgId) return [];
  const [host, ...path] = identity.split('/');
  const declared = (repository ?? '').replace(/\.git$/, '').split(/[/:]/);
  const name = declared.at(-1) ?? '';
  const namespace = declared.slice(-path.length, -1).join('/');
  const out: CoveringConnection[] = [];
  for (const connection of await listConnectionsOfOrg(orgId)) {
    const factory = factoryOf(connection.provider);
    if (!factory || factory.hostOf((connection.config ?? {}) as Record<string, unknown>) !== host) {
      continue;
    }
    const bound =
      connection.ownerType === 'instance'
        ? []
        : (await listBindingsForConnection(connection.id)).map(
            (p) => effectiveConfig(p) as Record<string, unknown>,
          );
    const evidence = await factory.reach({
      connectionId: connection.id,
      orgId,
      namespace,
      repository: name,
      bound,
    });
    if (evidence) {
      out.push({
        connectionId: connection.id,
        provider: connection.provider,
        name: connection.displayName ?? connection.provider,
        evidence,
      });
    }
  }
  return out;
}

export async function readSourceAccess(projectId: string): Promise<SourceAccess> {
  const [repository, pairs, admins] = await Promise.all([
    forgeReads().declaredRepository(projectId),
    listBindingsForProject(projectId),
    forgeReads().adminHolders(projectId),
  ]);
  const bound = pairs.flatMap((p) => {
    const factory = factoryOf(p.binding.provider);
    if (!factory) return [];
    return [
      {
        bindingId: p.binding.id,
        connectionId: p.connection.id,
        provider: p.binding.provider,
        host: factory.hostOf(effectiveConfig(p)),
        active: p.binding.active && p.connection.active,
        agentAccess: p.binding.agentAccess,
      },
    ];
  });
  const covering = await coveringConnections(projectId, repository);
  return { projectId, repository, bound, covering, admins };
}

export const bindDoor = (connectionId: string) =>
  `POST /api/integration-connections/${connectionId}/bindings`;

export const bindBody = (projectId: string) =>
  `{ "bindings": [{ "projectId": "${projectId}", "role": "source", "agentAccess": "all", "target": <the repository's row of GET /api/integration-connections/<id>/targets> }] }`;

/** The door that gets the project a source binding, naming the connection that covers it, then whom to ask. */
export function sourceDoorSaid(access: SourceAccess): string {
  const { projectId, repository, covering } = access;
  const holders = holdersSaid(access.admins);
  if (covering.length > 0) {
    const found = covering
      .map(
        (c) =>
          `connection ${c.connectionId} ("${c.name}", ${c.provider}, ${c.evidence}) already covers ${repository}: bind it with ${bindDoor(c.connectionId)}`,
      )
      .join('; or ');
    return `This organization's ${found}, body ${bindBody(projectId)} (GET /api/integration-connections/<id>/targets confirms a GitHub App lists the repository). ${holders}`;
  }
  const unknown = repository
    ? `No connection of this organization is recorded as covering ${repository}`
    : `The project declares no repository (\`source.git.repository\`, PUT /api/projects/${projectId}/config), so which connection covers it is unknown`;
  return `${unknown}: read GET /api/integration-connections and …/:id/targets; one that reaches it is bound with POST /api/integration-connections/:id/bindings, and a new one is added with POST /api/integration-connections (org.admin). ${holders}`;
}

export async function sourceDoorFor(projectId: string): Promise<string> {
  return sourceDoorSaid(await readSourceAccess(projectId));
}
