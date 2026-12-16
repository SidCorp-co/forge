// Reads of the server catalogue (ISS-1847): the views a master and a person read. A view carries no
// secret by construction: the table holds none.

import { type ServerView, serverActionsOf } from '@forge/contracts/servers';
import { asc, eq } from 'drizzle-orm';
import { type Db, db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { projects } from '../db/schema-projects.js';
import { servers } from '../db/schema-servers.js';

const selection = {
  id: servers.id,
  projectId: servers.projectId,
  projectSlug: projects.slug,
  name: servers.name,
  role: servers.role,
  kind: servers.kind,
  environment: servers.environment,
  holderId: servers.holderId,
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
  holderId: string | null;
  holderName: string | null;
  holderEmail: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export function serverView(row: Row): ServerView {
  return {
    id: row.id,
    projectId: row.projectId,
    projectSlug: row.projectSlug,
    name: row.name,
    role: row.role,
    kind: row.kind,
    environment: row.environment,
    holder: row.holderId
      ? { id: row.holderId, name: row.holderName ?? row.holderEmail ?? row.holderId }
      : null,
    actions: serverActionsOf(row.kind, row.environment),
    metrics: null,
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

/** Every machine a project declared, by name. */
export async function serversOfProject(projectId: string): Promise<ServerView[]> {
  const rows = await base(db).where(eq(servers.projectId, projectId)).orderBy(asc(servers.name));
  return rows.map(serverView);
}

/** The machine of that name in any project, or null: the catalogue's names are one space. */
export async function serverNamed(
  name: string,
  exec: Pick<Db, 'select'> = db,
): Promise<ServerView | null> {
  const [row] = await base(exec).where(eq(servers.name, name)).limit(1);
  return row ? serverView(row) : null;
}
