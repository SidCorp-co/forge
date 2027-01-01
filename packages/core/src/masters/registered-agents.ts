// The agent sessions a box registered that are not Claude Code (ISS-2414): each report upserts its
// record, and a session that falls stale or gone is told to its manager once, as a case.

import type { Refusal } from '@forge/contracts/refusal';
import {
  REGISTERED_AGENT_DOWN_STATES,
  type RegisteredAgent,
  type RegisteredAgentReport,
  type RegisteredAgentState,
} from '@forge/contracts/registered-agents';
import { scrubSecretsDeep } from '@forge/observability';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { type CaseActor, openCase, readCase, sayInCase } from '../cases/index.js';
import { db } from '../db/client.js';
import { devices, projects, registeredAgents, runners } from '../db/schema.js';
import { logger } from '../lib/logger.js';

type Row = typeof registeredAgents.$inferSelect;
type Outcome<T> = { ok: true; value: T } | { ok: false; refusals: Refusal[] };

const isDown = (s: RegisteredAgentState) =>
  (REGISTERED_AGENT_DOWN_STATES as readonly string[]).includes(s);

async function placed(deviceId: string, agents: readonly RegisteredAgentReport[]) {
  const slugs = [...new Set(agents.map((a) => a.project))];
  const found = await db
    .select({ id: projects.id, slug: projects.slug })
    .from(projects)
    .where(inArray(projects.slug, slugs));
  const served = await db
    .select({ projectId: runners.projectId })
    .from(runners)
    .where(eq(runners.deviceId, deviceId));
  const servedIds = new Set(served.map((r) => r.projectId));
  const bySlug = new Map(found.map((p) => [p.slug, p.id]));
  const refusals: Refusal[] = [];
  agents.forEach((a, i) => {
    const projectId = bySlug.get(a.project);
    const path = `/agents/${i}/project`;
    if (!projectId) {
      refusals.push({
        code: 'REGISTERED_AGENT_PROJECT_UNKNOWN',
        path,
        detail: `\`${a.project}\` is no project's slug; name the project the session serves by its slug`,
      });
    } else if (!servedIds.has(projectId)) {
      refusals.push({
        code: 'REGISTERED_AGENT_PROJECT_NOT_SERVED',
        path,
        detail: `this box runs no runner for \`${a.project}\`, so it registers no session there; bind the box to the project first`,
      });
    }
  });
  return { bySlug, refusals };
}

async function taken(deviceId: string, keyed: { projectId: string; name: string; i: number }[]) {
  const held = await db
    .select({ projectId: registeredAgents.projectId, name: registeredAgents.name })
    .from(registeredAgents)
    .where(
      and(
        inArray(
          registeredAgents.projectId,
          keyed.map((k) => k.projectId),
        ),
        inArray(
          registeredAgents.name,
          keyed.map((k) => k.name),
        ),
      ),
    );
  const mine = await db
    .select({ projectId: registeredAgents.projectId, name: registeredAgents.name })
    .from(registeredAgents)
    .where(eq(registeredAgents.deviceId, deviceId));
  const own = new Set(mine.map((r) => `${r.projectId}/${r.name}`));
  const heldKeys = new Set(held.map((r) => `${r.projectId}/${r.name}`));
  return keyed
    .filter((k) => heldKeys.has(`${k.projectId}/${k.name}`) && !own.has(`${k.projectId}/${k.name}`))
    .map(
      (k): Refusal => ({
        code: 'REGISTERED_AGENT_NAME_TAKEN',
        path: `/agents/${k.i}/name`,
        detail: `another box already registered \`${k.name}\` in this project; register it under another name`,
      }),
    );
}

const clean = (a: RegisteredAgentReport) =>
  scrubSecretsDeep({
    reason: a.reason,
    by: a.lastTurn?.by ?? null,
    summary: a.lastTurn?.summary ?? null,
  });

export async function recordRegisteredAgents(args: {
  deviceId: string;
  agents: RegisteredAgentReport[];
  now?: Date;
}): Promise<Outcome<{ recorded: number }>> {
  const now = args.now ?? new Date();
  const { bySlug, refusals } = await placed(args.deviceId, args.agents);
  if (refusals.length) return { ok: false, refusals };
  const keyed = args.agents.map((a, i) => ({
    projectId: bySlug.get(a.project) as string,
    name: a.name,
    i,
  }));
  const clash = await taken(args.deviceId, keyed);
  if (clash.length) return { ok: false, refusals: clash };
  const t = registeredAgents;
  await db.transaction(async (tx) => {
    for (const [i, a] of args.agents.entries()) {
      const said = clean(a);
      const facts = {
        manager: a.manager,
        program: a.program,
        sessionIdFile: a.sessionIdFile,
        sessionId: a.sessionId,
        transcript: a.transcript,
        callerLog: a.callerLog,
        state: a.state,
        reason: said.reason,
        lastTurnAt: a.lastTurn ? new Date(a.lastTurn.at) : null,
        lastTurnBy: said.by,
        lastTurnSummary: said.summary,
        reportedAt: now,
      };
      await tx
        .insert(t)
        .values({
          ...facts,
          projectId: keyed[i]?.projectId as string,
          deviceId: args.deviceId,
          name: a.name,
        })
        .onConflictDoUpdate({ target: [t.projectId, t.name], set: facts });
    }
  });
  await tellManagers(args.deviceId, keyed, now);
  return { ok: true, value: { recorded: args.agents.length } };
}

async function actorOf(deviceId: string): Promise<CaseActor & { box: string }> {
  const [box] = await db
    .select({ ownerId: devices.ownerId, name: devices.name })
    .from(devices)
    .where(eq(devices.id, deviceId))
    .limit(1);
  if (!box) throw new Error(`registered agents: no device ${deviceId}`);
  return { userId: box.ownerId, agency: 'agent', box: box.name };
}

async function tellManagers(
  deviceId: string,
  keyed: readonly { projectId: string; name: string }[],
  now: Date,
) {
  const rows: Row[] = [];
  for (const k of keyed) {
    const [row] = await db
      .select()
      .from(registeredAgents)
      .where(and(eq(registeredAgents.projectId, k.projectId), eq(registeredAgents.name, k.name)))
      .limit(1);
    if (row) rows.push(row);
  }
  const due = rows.filter((r) => isDown(r.state) === (r.managerToldAt === null));
  if (!due.length) return;
  const actor = await actorOf(deviceId);
  for (const row of due) {
    const set = isDown(row.state)
      ? await tellDown(actor, row, now)
      : await settleUp(actor, row, now);
    await db.update(registeredAgents).set(set).where(eq(registeredAgents.id, row.id));
  }
}

// the box speaks from the seat its manager does not hold, since a seat never waits on itself
const voiceOf = (manager: Row['manager']) => (manager === 'master' ? 'owner' : 'master');

async function tellDown(actor: CaseActor & { box: string }, row: Row, now: Date) {
  const out = await openCase(actor, row.projectId, {
    title: `Registered session ${row.name} reads ${row.state}`.slice(0, 200),
    as: voiceOf(row.manager),
    message: `${row.name} (${row.program} on ${actor.box}, serving the ${row.manager}) reads ${row.state} since ${now.toISOString()}: ${row.reason}. The box restarts and deletes nothing; look at it there, or drop the record with \`forge-runner agent forget ${row.name}\`. This case resolves itself once the session answers again.`,
    seats: [{ role: 'master' }, { role: 'owner' }],
    waitOn: { role: row.manager },
    options: [{ label: 'Looked at it on the box' }, { label: 'Forget the registration' }],
    recommendation: 'Looked at it on the box',
  });
  if (out.ok) {
    return {
      managerToldAt: now,
      managerCaseId: (out.value as { id: string }).id,
      managerTellError: null,
    };
  }
  const why = out.refusals.map((r) => `${r.code}: ${r.detail}`).join('; ');
  logger.warn(
    { name: row.name, projectId: row.projectId, why },
    'registered agents: manager not told',
  );
  return { managerToldAt: now, managerCaseId: null, managerTellError: why.slice(0, 1000) };
}

async function settleUp(actor: CaseActor, row: Row, now: Date) {
  if (row.managerCaseId) {
    const read = await readCase(actor, row.managerCaseId);
    if (read.ok && read.value.state !== 'resolved') {
      const back = `${row.name} answers again at ${now.toISOString()}, reading ${row.state}.`;
      await sayInCase(actor, row.managerCaseId, {
        as: voiceOf(row.manager),
        body: back,
        resolve: { outcome: back },
      });
    }
  }
  return { managerToldAt: null, managerCaseId: null, managerTellError: null };
}

export async function forgetRegisteredAgent(
  deviceId: string,
  name: string,
): Promise<Outcome<{ forgotten: string }>> {
  const gone = await db
    .delete(registeredAgents)
    .where(and(eq(registeredAgents.deviceId, deviceId), eq(registeredAgents.name, name)))
    .returning({ id: registeredAgents.id });
  if (gone.length) return { ok: true, value: { forgotten: name } };
  return {
    ok: false,
    refusals: [
      {
        code: 'REGISTERED_AGENT_NOT_REGISTERED',
        path: '/name',
        detail: `this box registered no session named \`${name}\`; \`forge-runner agent list\` names the ones it did`,
      },
    ],
  };
}

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

export async function listRegisteredAgents(where: {
  projectId: string;
  name?: string;
}): Promise<RegisteredAgent[]> {
  const rows = await db
    .select({ r: registeredAgents, boxName: devices.name, slug: projects.slug })
    .from(registeredAgents)
    .innerJoin(devices, eq(devices.id, registeredAgents.deviceId))
    .innerJoin(projects, eq(projects.id, registeredAgents.projectId))
    .where(
      and(
        eq(registeredAgents.projectId, where.projectId),
        where.name === undefined ? undefined : eq(registeredAgents.name, where.name),
      ),
    )
    .orderBy(asc(registeredAgents.name));
  return rows.map(({ r, boxName, slug }) => ({
    name: r.name,
    project: { id: r.projectId, slug },
    box: { id: r.deviceId, name: boxName },
    manager: r.manager,
    program: r.program,
    sessionIdFile: r.sessionIdFile,
    sessionId: r.sessionId,
    transcript: r.transcript,
    callerLog: r.callerLog,
    state: r.state,
    reason: r.reason,
    lastTurn: r.lastTurnAt
      ? { at: r.lastTurnAt.toISOString(), by: r.lastTurnBy, summary: r.lastTurnSummary }
      : null,
    registeredAt: r.registeredAt.toISOString(),
    reportedAt: r.reportedAt.toISOString(),
    managerToldAt: iso(r.managerToldAt),
    managerTellError: r.managerTellError,
  }));
}
