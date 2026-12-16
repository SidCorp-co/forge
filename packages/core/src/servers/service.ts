// Writes of the server catalogue and the one resolution every infrastructure command passes through
// (ISS-1847, REQ-126). Each write answers its refusals rather than throwing them.

import type {
  ServerCreateRequest,
  ServerUpdateRequest,
  ServerView,
} from '@forge/contracts/servers';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { servers } from '../db/schema-servers.js';
import { lockXact } from '../lib/advisory-lock.js';
import { effectiveProjectRole } from '../lib/authz.js';
import type { Refusal } from '../lib/refusal.js';
import { listProjectHeads } from '../projects/index.js';
import { serverNamed, serversOfProject } from './read.js';
import {
  emptyUpdateRefusal,
  holderRefusal,
  nameTakenRefusal,
  otherProjectRefusal,
  undeclaredRefusal,
  unknownRefusal,
} from './rules.js';

export type ServerOutcome<T> = ({ ok: true } & T) | { ok: false; refusals: Refusal[] };

async function slugOf(projectId: string): Promise<string> {
  const [head] = await listProjectHeads([projectId]);
  if (!head) throw new Error(`project ${projectId} has no head`);
  return head.slug;
}

async function holderFault(
  holderId: string | null | undefined,
  projectId: string,
): Promise<Refusal | null> {
  if (!holderId) return null;
  const access = await effectiveProjectRole(holderId, projectId);
  return access?.role ? null : holderRefusal(holderId, await slugOf(projectId));
}

export async function declareServer(
  projectId: string,
  request: ServerCreateRequest,
): Promise<ServerOutcome<{ server: ServerView }>> {
  const fault = await holderFault(request.holderId, projectId);
  if (fault) return { ok: false, refusals: [fault] };
  return db.transaction(async (tx) => {
    await lockXact(tx, 'servers', request.name);
    const taken = await serverNamed(request.name, tx);
    if (taken) {
      return {
        ok: false as const,
        refusals: [
          nameTakenRefusal({
            name: taken.name,
            projectId: taken.projectId,
            projectSlug: taken.projectSlug,
          }),
        ],
      };
    }
    await tx.insert(servers).values({
      projectId,
      name: request.name,
      role: request.role,
      kind: request.kind,
      environment: request.environment,
      holderId: request.holderId ?? null,
    });
    const server = await serverNamed(request.name, tx);
    if (!server) throw new Error(`server ${request.name} vanished after its insert`);
    return { ok: true as const, server };
  });
}

export async function changeServer(
  projectId: string,
  name: string,
  request: ServerUpdateRequest,
): Promise<ServerOutcome<{ server: ServerView }>> {
  if (Object.values(request).every((v) => v === undefined)) {
    return { ok: false, refusals: [emptyUpdateRefusal()] };
  }
  const found = await resolveServer(projectId, name);
  if (!found.ok) return found;
  const fault = await holderFault(request.holderId, projectId);
  if (fault) return { ok: false, refusals: [fault] };
  const set: Partial<typeof servers.$inferInsert> = { updatedAt: new Date() };
  if (request.role !== undefined) set.role = request.role;
  if (request.kind !== undefined) set.kind = request.kind;
  if (request.environment !== undefined) set.environment = request.environment;
  if (request.holderId !== undefined) set.holderId = request.holderId;
  await db.update(servers).set(set).where(eq(servers.id, found.server.id));
  const server = await serverNamed(name);
  if (!server) throw new Error(`server ${name} vanished after its update`);
  return { ok: true, server };
}

export async function removeServer(
  projectId: string,
  name: string,
): Promise<ServerOutcome<{ removed: string }>> {
  const found = await resolveServer(projectId, name);
  if (!found.ok) return found;
  await db.delete(servers).where(eq(servers.id, found.server.id));
  return { ok: true, removed: name };
}

/**
 * The one door every infrastructure command passes: the machine `name` as a command of `projectId`
 * may address it. A project with no declared machine is refused by the rule (BC-2), a machine of
 * another project by naming the machine and its project (BC-3), an unknown name by name.
 */
export async function resolveServer(
  projectId: string,
  name: string,
): Promise<ServerOutcome<{ server: ServerView }>> {
  const projectSlug = await slugOf(projectId);
  const own = await serversOfProject(projectId);
  const undeclared = undeclaredRefusal(projectSlug, own.length);
  if (undeclared) return { ok: false, refusals: [undeclared] };
  const named = await serverNamed(name);
  if (!named) return { ok: false, refusals: [unknownRefusal(name, projectSlug)] };
  const other = otherProjectRefusal(named, projectId, projectSlug);
  if (other) return { ok: false, refusals: [other] };
  return { ok: true, server: named };
}
