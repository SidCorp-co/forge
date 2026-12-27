// Reads of the server catalogue (ISS-1847): the views a master and a person read. A view carries no
// secret by construction: the table holds none.

import { type ServerServiceView, type ServerView, serverActionsOf } from '@forge/contracts/servers';
import { type TierFacts, tierOfResource } from '@forge/contracts/tiers';
import { asc, eq, inArray, or, sql } from 'drizzle-orm';
import { type Db, db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { projects } from '../db/schema-projects.js';
import { serverServices, servers } from '../db/schema-servers.js';
import { readTierFacts } from '../project-config/index.js';
import { serviceActions } from './approval.js';
import { agentHeld } from './rules.js';

const selection = {
  id: servers.id,
  projectId: servers.projectId,
  projectSlug: projects.slug,
  name: servers.name,
  role: servers.role,
  kind: servers.kind,
  environment: servers.environment,
  mode: servers.k8sMode,
  holderId: servers.holderId,
  approverIds: servers.approverIds,
  standingFullRights: servers.standingFullRights,
  agentSeenAt: servers.agentSeenAt,
  holderName: users.displayName,
  holderEmail: users.email,
  createdAt: servers.createdAt,
  updatedAt: servers.updatedAt,
};

type Row = {
  id: string;
  projectId: string;
  projectSlug: string;
  name: string;
  role: string;
  kind: ServerView['kind'];
  environment: ServerView['environment'];
  mode: ServerView['mode'];
  holderId: string | null;
  approverIds: string[];
  standingFullRights: boolean;
  agentSeenAt: Date | null;
  holderName: string | null;
  holderEmail: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** A service as the table holds it, before its project's policy says what an order for it meets. */
type HeldService = Omit<ServerServiceView, 'actions'>;

export function serverView(
  row: Row,
  services: HeldService[] = [],
  approvers: ServerView['approvers'] = [],
  facts?: TierFacts,
  serviceFacts: Map<string, TierFacts> = new Map(),
): ServerView {
  const read = tierOfResource(
    { kind: 'server', name: row.name, serverEnvironment: row.environment },
    facts ?? { environments: {}, declared: {} },
  );
  return {
    id: row.id,
    projectId: row.projectId,
    projectSlug: row.projectSlug,
    services: services.map((s) => {
      const theirs = serviceFacts.get(s.projectId);
      if (!theirs) throw new Error(`no tier facts were read for service ${s.name} of ${row.name}`);
      return { ...s, actions: serviceActions(theirs, row, s.environment) };
    }),
    name: row.name,
    role: row.role,
    kind: row.kind,
    mode: row.mode,
    environment: row.environment,
    tier: read.tier,
    holder: row.holderId
      ? { id: row.holderId, name: row.holderName ?? row.holderEmail ?? row.holderId }
      : null,
    approvers,
    standingFullRights: row.standingFullRights,
    agentSeenAt: row.agentSeenAt?.toISOString() ?? null,
    agentHeld:
      row.agentSeenAt !== null &&
      agentHeld(row.agentSeenAt.toISOString(), row.createdAt.toISOString(), new Date()),
    actions: serverActionsOf(row.kind, row.environment, facts?.allows[read.tier]),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function base(exec: Pick<Db, 'select'>) {
  return exec
    .select(selection)
    .from(servers)
    .innerJoin(projects, eq(projects.id, servers.projectId))
    .leftJoin(users, eq(users.id, servers.holderId));
}

type ServiceRow = HeldService & { serverId: string };

/** The services of these machines, by machine; `only` limits them to one project's own. */
async function servicesOf(
  serverIds: string[],
  only: string | null,
  exec: Pick<Db, 'select'> = db,
): Promise<Map<string, HeldService[]>> {
  const out = new Map<string, HeldService[]>();
  if (serverIds.length === 0) return out;
  const rows: ServiceRow[] = await exec
    .select({
      id: serverServices.id,
      serverId: serverServices.serverId,
      name: serverServices.name,
      projectId: serverServices.projectId,
      projectSlug: projects.slug,
      environment: serverServices.environment,
    })
    .from(serverServices)
    .innerJoin(projects, eq(projects.id, serverServices.projectId))
    .where(inArray(serverServices.serverId, serverIds))
    .orderBy(asc(serverServices.name));
  for (const { serverId, ...service } of rows) {
    if (only !== null && service.projectId !== only) continue;
    out.set(serverId, [...(out.get(serverId) ?? []), service]);
  }
  return out;
}

/** The approvers of these machines by name; one no longer a user reads by its id. */
async function approversOf(
  rows: { id: string; approverIds: string[] }[],
  exec: Pick<Db, 'select'> = db,
): Promise<Map<string, { id: string; name: string }[]>> {
  const ids = [...new Set(rows.flatMap((r) => r.approverIds))];
  const named =
    ids.length === 0
      ? []
      : await exec
          .select({ id: users.id, name: users.displayName, email: users.email })
          .from(users)
          .where(inArray(users.id, ids));
  const names = new Map(named.map((u) => [u.id, u.name ?? u.email ?? u.id]));
  return new Map(
    rows.map((r) => [r.id, r.approverIds.map((id) => ({ id, name: names.get(id) ?? id }))]),
  );
}

/**
 * Every machine a project is responsible for or runs a service on, by name. The responsible
 * project reads all of a machine's services; any other project reads its own.
 */
export async function serversOfProject(projectId: string): Promise<ServerView[]> {
  const rows = await base(db)
    .where(
      or(
        eq(servers.projectId, projectId),
        sql`${servers.id} IN (SELECT ${serverServices.serverId} FROM ${serverServices} WHERE ${serverServices.projectId} = ${projectId})`,
      ),
    )
    .orderBy(asc(servers.name));
  const services = await servicesOf(
    rows.map((r) => r.id),
    null,
  );
  const approvers = await approversOf(rows);
  const facts = await factsOf([
    ...rows.map((r) => r.projectId),
    ...[...services.values()].flat().map((v) => v.projectId),
  ]);
  return rows.map((r) =>
    serverView(
      r,
      (services.get(r.id) ?? []).filter(
        (v) => r.projectId === projectId || v.projectId === projectId,
      ),
      // another project's service on the machine does not read who may decide it
      r.projectId === projectId ? (approvers.get(r.id) ?? []) : null,
      facts.get(r.projectId),
      facts,
    ),
  );
}

async function factsOf(projectIds: string[]): Promise<Map<string, TierFacts>> {
  return new Map(
    await Promise.all(
      [...new Set(projectIds)].map(async (id) => [id, await readTierFacts(id)] as const),
    ),
  );
}

/** The machine of that name in any project, or null, with every one of its services: the names are one space. */
export async function serverNamed(
  name: string,
  exec: Pick<Db, 'select'> = db,
): Promise<ServerView | null> {
  const [row] = await base(exec).where(eq(servers.name, name)).limit(1);
  if (!row) return null;
  const services = await servicesOf([row.id], null, exec);
  const approvers = await approversOf([row], exec);
  const own = services.get(row.id) ?? [];
  const facts = await factsOf([row.projectId, ...own.map((v) => v.projectId)]);
  return serverView(row, own, approvers.get(row.id) ?? [], facts.get(row.projectId), facts);
}

/** The project responsible for the machine of that name: where an alert naming only the machine is filed. */
export async function machineOwnerOf(
  name: string,
): Promise<{ name: string; projectId: string; projectSlug: string } | null> {
  const [row] = await db
    .select({ name: servers.name, projectId: servers.projectId, projectSlug: projects.slug })
    .from(servers)
    .innerJoin(projects, eq(projects.id, servers.projectId))
    .where(eq(servers.name, name))
    .limit(1);
  return row ?? null;
}
