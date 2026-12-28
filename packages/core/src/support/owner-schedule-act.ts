// The owner's plain yes in a room puts a schedule in force (ISS-2288 c131, FB-1642): a prompt schedule
// or a daily review needs project.admin, which a project's master does not hold, so his OK in chat had
// no door. These acts make it as him through the schedule doors (`schedules/service.ts`), his own
// project.admin deciding, so the schedule is his and runs under his account; the answer names it, its
// kind, its times and that account, for the agent to tell him.

import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
import { HTTPException } from 'hono/http-exception';
import { isRefusal } from '../lib/refusal.js';
import {
  actorFor,
  enforceDeclared,
  onResolved,
  permissionRefusalFor,
  projectResource,
} from '../permissions/index.js';
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  updateSchedule,
} from '../schedules/index.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';

const NOTHING = 'Nothing was written';

export interface ScheduleMade {
  key: string;
  recorded: string;
  schedule: {
    id: string;
    name: string;
    kind: string;
    cron: string;
    timeZone: string | null;
    enabled: boolean;
    nextRunAt: string | null;
    runsAs: string;
  } | null;
}

interface Row {
  id: string;
  name: string;
  kind: string;
  cron: string;
  timeZone: string | null;
  enabled: boolean;
  nextRunAt: Date | null;
}

function madeOf(row: Row, runsAs: string, verb: string): ScheduleMade {
  const next = row.nextRunAt ? row.nextRunAt.toISOString() : null;
  const times = `cron ${row.cron}${row.timeZone ? ` in ${row.timeZone}` : ' (UTC)'}`;
  return {
    key: row.id,
    recorded: `schedule "${row.name}" (${row.kind}) ${verb}: ${times}, ${row.enabled ? `on, next run ${next ?? 'none'}` : 'off'}, runs under ${runsAs}'s account`,
    schedule: {
      id: row.id,
      name: row.name,
      kind: row.kind,
      cron: row.cron,
      timeZone: row.timeZone,
      enabled: row.enabled,
      nextRunAt: next,
      runsAs,
    },
  };
}

/** A refusal the schedule doors throw, passed on by its own words with nothing written. */
function doorRefused(err: unknown): OpsOutcome<never> {
  if (isRefusal(err)) return { ok: false, refusals: [...err.refusals] };
  if (err instanceof HTTPException && err.status < 500) {
    const code = (err.cause as { code?: string } | undefined)?.code ?? 'SUPPORT_SCHEDULE_REFUSED';
    return {
      ok: false,
      refusals: [{ code, path: '/schedule', detail: `${err.message}. ${NOTHING}` }],
    };
  }
  throw err;
}

/** `schedule.create` and `schedule.change`, as the owner, through the schedule doors. */
export async function scheduleAsOwner(
  input: SupportForgeActRequest,
  at: { projectId: string; userId: string; account: string },
): Promise<OpsOutcome<ScheduleMade>> {
  const refused = await permissionRefusalFor(
    actorFor(at.userId),
    'project.admin',
    projectResource(at.projectId),
    input.act === 'schedule.create' ? 'creating a schedule' : 'changing a schedule',
  );
  if (refused) {
    return {
      ok: false,
      refusals: [{ code: refused.code, path: '/act', detail: `${refused.detail}. ${NOTHING}` }],
    };
  }
  try {
    // the schedule doors check the permission their action declares: his project.admin, read above
    return await enforceDeclared(
      onResolved('project.admin', 'the project the owner act names'),
      {
        userId: at.userId,
        named: () => undefined,
        act: `forge_support.owner_forge_act ${input.act}`,
      },
      () => scheduleDoors(input, at),
    );
  } catch (err) {
    return doorRefused(err);
  }
}

async function scheduleDoors(
  input: SupportForgeActRequest,
  at: { projectId: string; userId: string; account: string },
): Promise<OpsOutcome<ScheduleMade>> {
  const s = input.schedule ?? {};
  if (input.act === 'schedule.create') {
    if (!s.cron) {
      return no(
        'SUPPORT_FORGE_ACT_SHAPE',
        '/schedule/cron',
        `schedule.create needs the times he asked for as schedule.cron (minute hour day month weekday, with timeZone where he named a local time). ${NOTHING}`,
      );
    }
    const row = await createSchedule(
      {
        projectId: at.projectId,
        name: input.item,
        cron: s.cron,
        ...(s.kind ? { kind: s.kind } : {}),
        ...(s.prompt ? { prompt: s.prompt } : {}),
        ...(s.timeZone ? { timeZone: s.timeZone } : {}),
        ...(s.enabled !== undefined ? { enabled: s.enabled } : {}),
      },
      at.userId,
      'human',
    );
    return { ok: true, value: madeOf(row, at.account, 'created') };
  }
  const held = (await listSchedules(at.projectId, at.userId)) as Row[];
  const target = held.find((r) => r.id === input.item) ?? held.filter((r) => r.name === input.item);
  const row = Array.isArray(target) ? (target.length === 1 ? target[0] : undefined) : target;
  if (!row) {
    return no(
      'SUPPORT_SCHEDULE_UNKNOWN',
      '/item',
      `${input.item} names ${Array.isArray(target) && target.length > 1 ? 'more than one' : 'no'} schedule of this project: name one by its id. Its schedules: ${held.map((r) => `"${r.name}" (${r.id})`).join(', ') || 'none'}. ${NOTHING}`,
    );
  }
  if (s.remove) {
    await deleteSchedule(row.id, at.userId);
    return {
      ok: true,
      value: {
        key: row.id,
        recorded: `schedule "${row.name}" (${row.kind}, cron ${row.cron}) removed; it runs no more`,
        schedule: null,
      },
    };
  }
  const { remove: _remove, kind, ...patch } = s;
  if (Object.keys(patch).length === 0 && kind === undefined) {
    return no(
      'SUPPORT_FORGE_ACT_SHAPE',
      '/schedule',
      `schedule.change takes what he changed: cron, timeZone, prompt, enabled (true turns it on, false off), or remove: true. ${NOTHING}`,
    );
  }
  const updated = await updateSchedule(
    row.id,
    { ...patch, ...(kind ? { kind } : {}) },
    at.userId,
    'human',
  );
  return { ok: true, value: madeOf(updated, at.account, 'changed') };
}
