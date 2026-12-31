import type {
  AdoptedSession,
  AdoptedSessionReport,
  AdoptedSessionsResponse,
} from '@forge/contracts/adopted-sessions';
import { scrubSecretsDeep } from '@forge/observability';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { adoptedSessions, devices } from '../db/schema.js';
import { holderProject } from './session-holder.js';
import {
  alertStops,
  closeOpen,
  DEFAULT_ALERT_AFTER_MS,
  historyOf,
  recordActs,
  recordEpisodes,
} from './session-stops.js';

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

export async function recordAdoptedSessions(args: {
  deviceId: string;
  sessions: AdoptedSessionReport[];
  now?: Date;
}): Promise<AdoptedSessionsResponse> {
  const now = args.now ?? new Date();
  const released: string[] = [];
  await db.transaction(async (tx) => {
    for (const s of args.sessions) {
      const lastActivityAt =
        s.lastActivityAgoMs === null ? null : new Date(now.getTime() - s.lastActivityAgoMs);
      const dialog = s.dialog ? { ...scrubSecretsDeep(s.dialog), seenAt: now.toISOString() } : null;
      const releasing = s.state === 'released';
      if (releasing) released.push(s.name);
      const row = {
        deviceId: args.deviceId,
        name: s.name,
        folder: s.folder,
        role: s.role,
        socket: s.socket,
        target: s.target,
        attachCommand: s.attachCommand,
        state: s.state,
        dialog,
        pane: s.pane,
        lastActivityAt,
        adoptedAt: now,
        reportedAt: now,
        goneAt: s.state === 'gone' ? now : null,
        releasedAt: releasing ? now : null,
        level: s.level ?? ('watch' as const),
        holder: s.holder ?? null,
      };
      const t = adoptedSessions;
      await tx
        .insert(t)
        .values(row)
        .onConflictDoUpdate({
          target: [t.deviceId, t.name],
          set: releasing
            ? {
                state: 'released',
                dialog: null,
                reportedAt: now,
                releasedAt: sql`coalesce(${t.releasedAt}, ${now.toISOString()}::timestamptz)`,
              }
            : {
                folder: row.folder,
                role: row.role,
                socket: row.socket,
                target: row.target,
                attachCommand: row.attachCommand,
                state: row.state,
                // the dialog keeps the time it was first seen while the same text stands
                dialog: dialog
                  ? sql`CASE WHEN ${t.dialog} ->> 'text' = ${dialog.text} THEN ${t.dialog} ELSE ${JSON.stringify(dialog)}::jsonb END`
                  : null,
                pane: row.pane,
                lastActivityAt,
                reportedAt: now,
                goneAt:
                  s.state === 'gone'
                    ? sql`coalesce(${t.goneAt}, ${now.toISOString()}::timestamptz)`
                    : null,
                // a released name adopted again is a new watch
                adoptedAt: sql`CASE WHEN ${t.releasedAt} IS NULL THEN ${t.adoptedAt} ELSE ${now.toISOString()}::timestamptz END`,
                releasedAt: null,
                level: row.level,
                holder: row.holder,
              },
        });
      const ref = { deviceId: args.deviceId, name: s.name };
      await recordEpisodes(tx, ref, s.episodes ?? []);
      await recordActs(tx, ref, s.acts ?? []);
      if (releasing) await closeOpen(tx, ref, now);
    }
  });
  for (const s of args.sessions) {
    const to =
      s.level === 'managed' && s.state !== 'released'
        ? {
            ...(await holderProject(s.holder ?? '')),
            alertAfterMs: s.alertAfterMs ?? DEFAULT_ALERT_AFTER_MS,
            isMaster: false,
            label: `Adopted session ${s.name}`,
            attach: s.attachCommand,
          }
        : null;
    await alertStops({ deviceId: args.deviceId, name: s.name }, to, now);
  }
  return { recorded: args.sessions.length, released };
}

export async function listAdoptedSessions(where: {
  deviceId?: string;
  ownerId?: string;
}): Promise<AdoptedSession[]> {
  const scope =
    where.deviceId !== undefined
      ? eq(adoptedSessions.deviceId, where.deviceId)
      : where.ownerId !== undefined
        ? inArray(
            adoptedSessions.deviceId,
            db.select({ id: devices.id }).from(devices).where(eq(devices.ownerId, where.ownerId)),
          )
        : sql`false`;
  const rows = await db
    .select({ s: adoptedSessions, boxName: devices.name })
    .from(adoptedSessions)
    .innerJoin(devices, eq(devices.id, adoptedSessions.deviceId))
    .where(and(scope, isNull(adoptedSessions.releasedAt)))
    .orderBy(asc(devices.name), asc(adoptedSessions.name));
  const histories = await Promise.all(rows.map(({ s }) => historyOf(s.deviceId, s.name)));
  return rows.map(({ s, boxName }, i) => ({
    level: s.level,
    holder: s.holder,
    history: histories[i] ?? [],
    name: s.name,
    box: { id: s.deviceId, name: boxName },
    folder: s.folder,
    role: s.role,
    state: s.state as AdoptedSession['state'],
    dialog: (s.dialog as AdoptedSession['dialog']) ?? null,
    lastActivityAt: iso(s.lastActivityAt),
    attachCommand: s.attachCommand,
    adoptedAt: s.adoptedAt.toISOString(),
    reportedAt: s.reportedAt.toISOString(),
    goneAt: iso(s.goneAt),
  }));
}
