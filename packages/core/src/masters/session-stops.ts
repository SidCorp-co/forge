// What a box saw a session stopped on (ISS-2408): each episode and each act recorded, and a stop that
// stands past its time raised to its holder as a case, an agent's seat first.

import type { AdoptedAct, AdoptedSessionEvent } from '@forge/contracts/adopted-sessions';
import {
  SESSION_STOP_ALERT_AFTER_MS,
  type SessionStop,
  type SessionStopKind,
} from '@forge/contracts/session-stops';
import { scrubSecretsDeep } from '@forge/observability';
import { and, desc, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { type CaseActor, openCase, readCase, sayInCase } from '../cases/index.js';
import { db, type Tx } from '../db/client.js';
import { devices, sessionStops } from '../db/schema.js';
import { logger } from '../lib/logger.js';

export interface SessionRef {
  deviceId: string;
  name: string;
}

export interface Episode extends SessionStop {
  firstSeenAt: number;
  clearedAt: number | null;
}

const of = (s: SessionRef) =>
  and(eq(sessionStops.deviceId, s.deviceId), eq(sessionStops.sessionName, s.name));
const open = (s: SessionRef) =>
  and(of(s), eq(sessionStops.record, 'stop'), isNull(sessionStops.clearedAt));

export async function recordEpisodes(tx: Tx, s: SessionRef, episodes: readonly Episode[]) {
  for (const e of episodes) {
    const clean = scrubSecretsDeep({ text: e.text, options: e.options });
    const clearedAt = e.clearedAt === null ? null : new Date(e.clearedAt);
    await tx
      .insert(sessionStops)
      .values({
        deviceId: s.deviceId,
        sessionName: s.name,
        record: 'stop',
        kind: e.kind,
        ...clean,
        firstSeenAt: new Date(e.firstSeenAt),
        clearedAt,
      })
      .onConflictDoUpdate({
        target: [
          sessionStops.deviceId,
          sessionStops.sessionName,
          sessionStops.record,
          sessionStops.firstSeenAt,
        ],
        set: { ...clean, ...(clearedAt ? { clearedAt } : {}) },
      });
  }
}

export async function recordActs(
  tx: Tx,
  s: SessionRef,
  acts: readonly { act: AdoptedAct; at: number; detail: string }[],
) {
  for (const a of acts) {
    await tx
      .insert(sessionStops)
      .values({
        deviceId: s.deviceId,
        sessionName: s.name,
        record: a.act,
        text: scrubSecretsDeep({ detail: a.detail }).detail,
        firstSeenAt: new Date(a.at),
        clearedAt: new Date(a.at),
      })
      .onConflictDoNothing();
  }
}

/** A box that only says what stands now: the episode opens with its first word and closes with its last. */
export async function recordStanding(tx: Tx, s: SessionRef, stop: SessionStop | null, now: Date) {
  const [held] = await tx.select().from(sessionStops).where(open(s)).limit(1);
  if (held && held.kind === stop?.kind) return;
  await closeOpen(tx, s, now);
  if (stop) await recordEpisodes(tx, s, [{ ...stop, firstSeenAt: now.getTime(), clearedAt: null }]);
}

export async function closeOpen(tx: Tx, s: SessionRef, now: Date) {
  await tx.update(sessionStops).set({ clearedAt: now }).where(open(s));
}

export interface AlertTarget {
  projectId: string | null;
  /** Why no project could be told, where `projectId` is null. */
  unnamed?: string;
  alertAfterMs: number;
  /** A master cannot be asked about its own stop. */
  isMaster: boolean;
  /** How the session is named and opened. */
  label: string;
  attach: string;
}

export const DEFAULT_ALERT_AFTER_MS = SESSION_STOP_ALERT_AFTER_MS;

const STOPPED_ON: Record<SessionStopKind, string> = {
  dialog: 'a dialog',
  permission: 'a permission prompt',
  development_channels: 'the development-channels warning',
  account_switch: 'the account-switch dialog',
  login_required: 'a login that ran out',
  auto_continue_stopped: 'automatic continue stopped by a login change',
  usage_limit: 'the account usage limit',
};

type Row = typeof sessionStops.$inferSelect;

async function actorOf(deviceId: string): Promise<CaseActor> {
  const [box] = await db
    .select({ ownerId: devices.ownerId })
    .from(devices)
    .where(eq(devices.id, deviceId))
    .limit(1);
  if (!box) throw new Error(`session stops: no device ${deviceId}`);
  return { userId: box.ownerId, agency: 'agent' };
}

const askOf = (row: Row, to: AlertTarget) => {
  const listed = row.options.length ? ` Its options: ${row.options.join(' | ')}.` : '';
  const kind = row.kind as SessionStopKind;
  return {
    title: `${to.label} is stopped on ${STOPPED_ON[kind]}`.slice(0, 200),
    as: 'master' as const,
    message: `${to.label} has stood on ${STOPPED_ON[kind]} since ${row.firstSeenAt.toISOString()}: ${row.text}.${listed} Open it with \`${to.attach}\` and clear it; this case resolves itself once it clears.`,
    options: [{ label: 'Cleared it on the box' }, { label: 'I cannot clear it' }],
    recommendation: 'Cleared it on the box',
  };
};

async function openFor(actor: CaseActor, projectId: string, row: Row, to: AlertTarget) {
  const ask = askOf(row, to);
  const seats = [{ role: 'master' as const }, { role: 'owner' as const }];
  const first = await openCase(actor, projectId, {
    ...ask,
    seats: [...seats, { role: 'admin_agent' }],
    waitOn: { role: 'admin_agent' },
  });
  if (first.ok || !first.refusals.some((r) => r.code === 'CASE_WAIT_TARGET_INVALID')) return first;
  // no agent holds project.admin: the master's pass owes an open case, and only its own stop goes to the owner
  const { options, recommendation, ...plain } = ask;
  return openCase(actor, projectId, {
    ...plain,
    seats,
    ...(to.isMaster ? { waitOn: { role: 'owner' }, options, recommendation } : {}),
  });
}

async function settle(actor: CaseActor, row: Row) {
  const caseId = row.caseId as string;
  const read = await readCase(actor, caseId);
  if (!read.ok || read.value.state === 'resolved') return;
  const cleared = `It cleared at ${row.clearedAt?.toISOString()}.`;
  if (read.value.waitingOn && read.value.waitingOn.role !== 'master') {
    await sayInCase(actor, caseId, {
      as: 'master',
      body: cleared,
      withdraw: { reason: 'the session is no longer stopped', evidence: cleared },
    });
  }
  await sayInCase(actor, caseId, { as: 'master', body: cleared, resolve: { outcome: cleared } });
}

/** Resolve the case of each stop that cleared, then raise each that has stood its time. */
export async function alertStops(s: SessionRef, to: AlertTarget | null, now: Date) {
  const cleared = await db
    .select()
    .from(sessionStops)
    .where(and(of(s), isNotNull(sessionStops.caseId), isNotNull(sessionStops.clearedAt)));
  if (cleared.length === 0 && !to) return;
  const actor = await actorOf(s.deviceId);
  for (const row of cleared) await settle(actor, row);
  if (!to) return;
  const due = await db
    .select()
    .from(sessionStops)
    .where(
      and(
        open(s),
        isNull(sessionStops.caseId),
        lte(sessionStops.firstSeenAt, new Date(now.getTime() - to.alertAfterMs)),
      ),
    );
  for (const row of due) {
    const out = to.projectId ? await openFor(actor, to.projectId, row, to) : null;
    const said = out?.ok
      ? { caseId: (out.value as { id: string }).id, alertError: null }
      : {
          alertError: out
            ? out.refusals.map((r) => `${r.code}: ${r.detail}`).join('; ')
            : (to.unnamed ?? 'no project to tell'),
        };
    if (said.alertError)
      logger.warn({ ...s, why: said.alertError }, 'session stops: nobody was told');
    await db.update(sessionStops).set(said).where(eq(sessionStops.id, row.id));
  }
}

export async function historyOf(deviceId: string, name: string): Promise<AdoptedSessionEvent[]> {
  const rows = await db
    .select()
    .from(sessionStops)
    .where(of({ deviceId, name }))
    .orderBy(desc(sessionStops.firstSeenAt), sql`${sessionStops.id}`)
    .limit(20);
  return rows.map((r) => ({
    record: r.record,
    kind: r.kind,
    text: r.text,
    firstSeenAt: r.firstSeenAt.toISOString(),
    clearedAt: r.clearedAt?.toISOString() ?? null,
    caseId: r.caseId,
    alertError: r.alertError,
  }));
}
