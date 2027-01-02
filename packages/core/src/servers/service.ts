// Writes of the server catalogue and the one resolution every infrastructure command passes through
// (ISS-1847, REQ-126). Each write answers its refusals rather than throwing them.

import type {
  ServerCreateRequest,
  ServerEnvironment,
  ServerServiceCreateRequest,
  ServerServiceView,
  ServerUpdateRequest,
  ServerView,
} from '@forge/contracts/servers';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema-projects.js';
import { serverServices, servers } from '../db/schema-servers.js';
import { lockXact } from '../lib/advisory-lock.js';
import { effectiveProjectRole } from '../lib/authz.js';
import type { Refusal } from '../lib/refusal.js';
import {
  readTierFacts,
  recordProductionAct,
  serverLooseningRefusals,
} from '../project-config/index.js';
import { listProjectHeads } from '../projects/index.js';
import { lastClaimOn } from './agent-heartbeat.js';
import { serviceActions } from './approval.js';
import {
  liftFault,
  liftsApproval,
  lowerDecision,
  recordSetChange,
  recordStandingChange,
} from './approvers.js';
import { serverNamed, serversOfProject } from './read.js';
import {
  agentHeld,
  approverRefusal,
  emptyUpdateRefusal,
  holderRefusal,
  modeFault,
  nameTakenRefusal,
  noAgentDetail,
  otherProjectRefusal,
  prodServiceHeldRefusal,
  serviceNameTakenRefusal,
  serviceNoneRefusal,
  serviceOtherProjectRefusal,
  serviceProjectRefusal,
  serviceRequiredRefusal,
  serviceUnknownRefusal,
  standingSharedRefusal,
  textSecretFault,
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

/** The set as written: each user once, each a member of the project; a user outside it is refused by name. */
async function approversFault(
  ids: string[] | undefined,
  projectId: string,
): Promise<{ refusal: Refusal } | { ids: string[] }> {
  const unique = [...new Set(ids ?? [])];
  for (const id of unique) {
    const access = await effectiveProjectRole(id, projectId);
    if (!access?.role) return { refusal: approverRefusal(id, await slugOf(projectId)) };
  }
  return { ids: unique };
}

/** The slugs of every project the machine carries: its responsible project and the owner of each service. */
export async function projectsOf(machineId: string, responsibleId: string): Promise<string[]> {
  const rows = await db
    .select({ id: serverServices.projectId, slug: projects.slug })
    .from(serverServices)
    .innerJoin(projects, eq(projects.id, serverServices.projectId))
    .where(eq(serverServices.serverId, machineId));
  const [own] = await listProjectHeads([responsibleId]);
  const bySlug = new Map(rows.map((r) => [r.id, r.slug]));
  if (own) bySlug.set(responsibleId, own.slug);
  return [...bySlug.values()].sort();
}

export async function declareServer(
  projectId: string,
  request: ServerCreateRequest,
  by?: { id: string; agency: 'human' | 'agent' },
): Promise<ServerOutcome<{ server: ServerView }>> {
  const kindFault = modeFault(request.name, request.kind, request.mode ?? null);
  if (kindFault) return { ok: false, refusals: [kindFault] };
  const roleLeak = textSecretFault(request.role, '/role', 1);
  if (roleLeak) return { ok: false, refusals: [roleLeak] };
  const fault = await holderFault(request.holderId, projectId);
  if (fault) return { ok: false, refusals: [fault] };
  const approvers = await approversFault(request.approverIds, projectId);
  if ('refusal' in approvers) return { ok: false, refusals: [approvers.refusal] };
  const declared = await db.transaction(async (tx) => {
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
    const [machine] = await tx
      .insert(servers)
      .values({
        projectId,
        name: request.name,
        role: request.role,
        kind: request.kind,
        environment: request.environment,
        k8sMode: request.mode ?? null,
        holderId: request.holderId ?? null,
        approverIds: approvers.ids,
        standingFullRights: request.standingFullRights ?? false,
      })
      .returning({ id: servers.id });
    if (!machine) throw new Error(`server ${request.name} returned no row`);
    // a machine starts with one service of its own name for the project that declared it
    await tx.insert(serverServices).values({ serverId: machine.id, projectId, name: request.name });
    const server = await serverNamed(request.name, tx);
    if (!server) throw new Error(`server ${request.name} vanished after its insert`);
    return { ok: true as const, server };
  });
  if (declared.ok && by && approvers.ids.length > 0) {
    await recordSetChange(declared.server, by, [], approvers.ids);
  }
  if (declared.ok && by && request.standingFullRights) {
    await recordStandingChange(declared.server, by, false, true);
  }
  return declared;
}

export async function changeServer(
  projectId: string,
  name: string,
  request: ServerUpdateRequest,
  by?: { id: string; agency: 'human' | 'agent' },
): Promise<ServerOutcome<{ server: ServerView }>> {
  if (Object.values(request).every((v) => v === undefined)) {
    return { ok: false, refusals: [emptyUpdateRefusal()] };
  }
  const found = await resolveOwnMachine(projectId, name);
  if (!found.ok) return found;
  const opened = await serverLooseningRefusals({
    projectId,
    agency: by?.agency,
    name,
    was: found.server.environment,
    now: request.environment ?? found.server.environment,
  });
  if (opened.length > 0) return { ok: false, refusals: opened };
  const finalKind = request.kind ?? found.server.kind;
  const finalMode = request.mode === undefined ? found.server.mode : request.mode;
  const kindFault = modeFault(name, finalKind, finalMode);
  if (kindFault) return { ok: false, refusals: [kindFault] };
  const roleLeak = textSecretFault(request.role, '/role', 1);
  if (roleLeak) return { ok: false, refusals: [roleLeak] };
  const fault = await holderFault(request.holderId, projectId);
  if (fault) return { ok: false, refusals: [fault] };
  const approvers =
    request.approverIds === undefined ? null : await approversFault(request.approverIds, projectId);
  if (approvers && 'refusal' in approvers) return { ok: false, refusals: [approvers.refusal] };
  if (request.standingFullRights === true && !found.server.standingFullRights) {
    const carried = await projectsOf(found.server.id, found.server.projectId);
    if (carried.length > 1) {
      return { ok: false, refusals: [standingSharedRefusal(name, carried)] };
    }
  }
  const set: Partial<typeof servers.$inferInsert> = { updatedAt: new Date() };
  if (request.standingFullRights !== undefined) set.standingFullRights = request.standingFullRights;
  if (approvers) set.approverIds = approvers.ids;
  if (request.role !== undefined) set.role = request.role;
  if (request.kind !== undefined) set.kind = request.kind;
  set.k8sMode = finalMode;
  if (request.environment !== undefined) set.environment = request.environment;
  if (request.holderId !== undefined) set.holderId = request.holderId;
  await db.update(servers).set(set).where(eq(servers.id, found.server.id));
  const was = (found.server.approvers ?? []).map((a) => a.id);
  if (approvers && by && [...was].sort().join() !== [...approvers.ids].sort().join()) {
    await recordSetChange(found.server, by, was, approvers.ids);
  }
  if (
    by &&
    request.standingFullRights !== undefined &&
    request.standingFullRights !== found.server.standingFullRights
  ) {
    await recordStandingChange(
      found.server,
      by,
      found.server.standingFullRights,
      request.standingFullRights,
    );
  }
  const server = await serverNamed(name);
  if (!server) throw new Error(`server ${name} vanished after its update`);
  return { ok: true, server };
}

type Remover = { id: string; agency: 'human' | 'agent' };

async function prodDropFault(
  machine: ServerView,
  prod: { name: string }[],
  by: Remover | undefined,
): Promise<Refusal | null> {
  if (!by || prod.length === 0) return null;
  const names = prod.map((v) => v.name);
  const decision = await lowerDecision(machine, machine.environment === 'prod');
  // a person signed in removes a prod service as before; where the policy lets it, so does an agent
  if (by.agency === 'agent' && decision.reach !== 'allow') return prodServiceHeldRefusal(names);
  await recordProductionAct({
    projectId: machine.projectId,
    tier: decision.tier,
    act: decision.act,
    door: 'server.remove_service',
    resource: { kind: 'server', name: machine.name },
    userId: by.id,
    agency: by.agency,
    personAct: true,
    detail: { services: names.join(', ') },
  });
  return null;
}

export async function removeServer(
  projectId: string,
  name: string,
  by?: Remover,
): Promise<ServerOutcome<{ removed: string }>> {
  const found = await resolveOwnMachine(projectId, name);
  if (!found.ok) return found;
  const opened = await serverLooseningRefusals({
    projectId,
    agency: by?.agency,
    name,
    was: found.server.environment,
    now: null,
  });
  if (opened.length > 0) return { ok: false, refusals: opened };
  const prod = found.server.services.filter((v) => v.environment === 'prod');
  const held = await prodDropFault(found.server, prod, by);
  if (held) return { ok: false, refusals: [held] };
  await db.delete(servers).where(eq(servers.id, found.server.id));
  return { ok: true, removed: name };
}

/** The machine `name` as its responsible project's admin may change it: another project's is refused by name. */
export async function resolveOwnMachine(
  projectId: string,
  name: string,
): Promise<ServerOutcome<{ server: ServerView }>> {
  const projectSlug = await slugOf(projectId);
  const named = await serverNamed(name);
  if (!named) return { ok: false, refusals: [unknownRefusal(name, projectSlug)] };
  const other = otherProjectRefusal(named, projectId, projectSlug);
  if (other) return { ok: false, refusals: [other] };
  return { ok: true, server: named };
}

/** Attach a service to a machine; `projectId` (the service's owner) need not be the machine's responsible project. */
export async function addService(
  machineProjectId: string,
  machine: string,
  request: ServerServiceCreateRequest,
  by: { id: string; agency: 'human' | 'agent' },
): Promise<ServerOutcome<{ service: ServerServiceView }>> {
  const found = await resolveOwnMachine(machineProjectId, machine);
  if (!found.ok) return found;
  if (liftsApproval(found.server, null, request.environment ?? null)) {
    const environment = request.environment as ServerEnvironment;
    const fault = await liftFault(found.server, request.name, environment, by);
    if (fault) return { ok: false, refusals: [fault] };
  }
  const [head] = await listProjectHeads([request.projectId]);
  if (!head) return { ok: false, refusals: [serviceProjectRefusal(request.projectId)] };
  const unheld = await unheldFault(found.server, request.name, head.slug);
  if (unheld) return { ok: false, refusals: [unheld] };
  const facts = await readTierFacts(request.projectId);
  return db.transaction(async (tx) => {
    await lockXact(tx, 'servers', `${found.server.id}/${request.name}`);
    if (found.server.standingFullRights) {
      const carried = await projectsOf(found.server.id, found.server.projectId);
      if (!carried.includes(head.slug)) {
        return {
          ok: false as const,
          refusals: [standingSharedRefusal(machine, [...carried, head.slug].sort())],
        };
      }
    }
    const [taken] = await tx
      .select({ projectId: serverServices.projectId })
      .from(serverServices)
      .where(
        and(eq(serverServices.serverId, found.server.id), eq(serverServices.name, request.name)),
      );
    if (taken) {
      const [owner] = await listProjectHeads([taken.projectId]);
      return {
        ok: false as const,
        refusals: [serviceNameTakenRefusal(request.name, machine, owner?.slug ?? taken.projectId)],
      };
    }
    const [row] = await tx
      .insert(serverServices)
      .values({
        serverId: found.server.id,
        projectId: request.projectId,
        name: request.name,
        environment: request.environment ?? null,
      })
      .returning();
    if (!row) throw new Error('a service insert returned no row');
    return {
      ok: true as const,
      service: {
        id: row.id,
        name: row.name,
        projectId: row.projectId,
        projectSlug: head.slug,
        environment: row.environment,
        actions: serviceActions(facts, found.server, row.environment),
      },
    };
  });
}

async function unheldFault(
  machine: ServerView,
  service: string,
  projectSlug: string,
): Promise<Refusal | null> {
  if (agentHeld(machine.agentSeenAt, machine.createdAt, new Date())) return null;
  const order = { service, projectSlug, holderRuns: true };
  const outcome = `service ${service} would take orders no agent runs, so it was not added`;
  const detail = noAgentDetail(machine, await lastClaimOn(machine.name), order, outcome);
  return { code: 'SERVER_NO_INFRA_AGENT', path: '/server', detail };
}

export async function removeService(
  machineProjectId: string,
  machine: string,
  service: string,
  by: Remover,
): Promise<ServerOutcome<{ removed: string }>> {
  const found = await resolveOwnMachine(machineProjectId, machine);
  if (!found.ok) return found;
  const slug = await slugOf(machineProjectId);
  const held = found.server.services.filter((v) => v.name === service && v.environment === 'prod');
  const fault = await prodDropFault(found.server, held, by);
  if (fault) return { ok: false, refusals: [fault] };
  const [gone] = await db
    .delete(serverServices)
    .where(and(eq(serverServices.serverId, found.server.id), eq(serverServices.name, service)))
    .returning({ id: serverServices.id });
  if (!gone) return { ok: false, refusals: [serviceUnknownRefusal(service, machine, slug)] };
  return { ok: true, removed: service };
}

/** The machine as `projectId` may read it: only its responsible project reads who decides it. */
const readBy = (machine: ServerView, projectId: string): ServerView =>
  machine.projectId === projectId ? machine : { ...machine, approvers: null };

/**
 * The one door every infrastructure command passes: the service of machine `name` that a command of
 * `projectId` is for. A project with no machine of its own and no service anywhere is refused by the rule (BC-2); a machine
 * the project has no service on, and a service of another project, by naming the service, the machine
 * and the project (BC-3, BC-29); an unknown name by name. A project with one service on the machine
 * needs not name it; with several it must.
 */
export async function resolveServer(
  projectId: string,
  name: string,
  service?: string,
): Promise<ServerOutcome<{ server: ServerView; service: ServerServiceView }>> {
  const projectSlug = await slugOf(projectId);
  const own = await serversOfProject(projectId);
  // a machine the project is responsible for counts as declared though it owns no service on it
  const undeclared = undeclaredRefusal(projectSlug, own.length);
  if (undeclared) return { ok: false, refusals: [undeclared] };
  const named = await serverNamed(name);
  if (!named) return { ok: false, refusals: [unknownRefusal(name, projectSlug)] };
  const mine = named.services.filter((v) => v.projectId === projectId);
  if (service !== undefined) {
    const asked = named.services.find((v) => v.name === service);
    if (!asked) return { ok: false, refusals: [serviceUnknownRefusal(service, name, projectSlug)] };
    if (asked.projectId !== projectId) {
      return {
        ok: false,
        refusals: [serviceOtherProjectRefusal(service, name, asked.projectSlug, projectSlug)],
      };
    }
    return { ok: true, server: readBy(named, projectId), service: asked };
  }
  const [only, ...rest] = mine;
  if (!only) {
    const other = otherProjectRefusal(named, projectId, projectSlug);
    return { ok: false, refusals: [other ?? serviceNoneRefusal(name, projectSlug)] };
  }
  if (rest.length > 0) {
    return {
      ok: false,
      refusals: [
        serviceRequiredRefusal(
          name,
          projectSlug,
          mine.map((v) => v.name),
        ),
      ],
    };
  }
  return { ok: true, server: readBy(named, projectId), service: only };
}
