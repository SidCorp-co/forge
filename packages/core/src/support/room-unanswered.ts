import { and, asc, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { lockXact } from '../lib/advisory-lock.js';
import { logger } from '../lib/logger.js';
import { findProjectSlugs } from '../projects/index.js';
import { UNANSWERED_ALARM_TOOL } from './alarm-raised.js';
import { answersOfConfig, supportConfigOf } from './grants.js';
import { wakeMasters } from './master-voice.js';
import { roomMessagesOwedOn } from './master-voice-owed.js';
import { masterAbsence, noticeProjectOf } from './notice-project.js';
import { placedAsExchange } from './placed-exchange.js';
import { REACT_TOOL } from './react-act.js';
import { raiseRoomAlarm } from './room-alarm.js';
import { insertAction, roomById } from './store.js';
import { answersOfRow, postAnswersOf, settlesThread } from './thread-answer.js';
import { sessionOwes } from './turn-retry.js';

// A master stood down, absent or silent is named: nobody else says why the room waits (ISS-2327).
export const UNANSWERED_ALARM_MS = 5 * 60_000;
export const UNANSWERED_HORIZON_MS = 2 * 60 * 60_000;

interface Waiting {
  id: string;
  roomId: string;
  projectId: string;
  rid: string;
  thread: string;
  messageId: string;
  author: string | null;
  masters: unknown;
  input: unknown;
  createdAt: Date;
}

export async function alarmUnanswered(now: Date = new Date()): Promise<number> {
  const waiting = await unansweredSince(now);
  let alarmed = 0;
  for (const m of waiting) {
    await alarmOne(m, now).then(
      () => {
        alarmed += 1;
      },
      (err: unknown) =>
        logger.error({ err, action: m.id }, 'support: alarming an unanswered message failed'),
    );
  }
  return alarmed;
}

// one chat message, every version of it: its first record keys the alarm and starts the clock (ISS-2327 c3)
async function unansweredSince(now: Date): Promise<Waiting[]> {
  const horizon = new Date(now.getTime() - UNANSWERED_HORIZON_MS);
  const rows = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      projectId: supportActions.projectId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      messageId: sql<string>`COALESCE(${supportActions.input}->>'editOf', ${supportActions.externalId}, ${supportActions.id}::text)`,
      edit: sql<boolean>`${supportActions.input} ? 'editOf'`,
      author: supportActions.actorLabel,
      masters: sql<unknown>`${supportActions.output}->'voiced'->'projects'`,
      input: supportActions.input,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        gt(supportActions.createdAt, horizon),
        sql`COALESCE((${supportActions.output}->'voiced'->>'notYours')::boolean, false) = false`,
        sql`${supportActions.input}->>'bot' IS NULL AND ${supportActions.input}->>'context' IS NULL`,
        sql`NOT ${placedAsExchange}`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const due = new Date(now.getTime() - UNANSWERED_ALARM_MS);
  const messages = [...versionsByMessage(rows).values()].filter(
    (v) => (v[0] as Waiting).createdAt <= due,
  );
  if (messages.length === 0) return [];
  const versions = messages.flat();
  const settled = await db
    .select({
      rid: supportRooms.rid,
      thread: supportActions.thread,
      tool: supportActions.tool,
      messageId: supportActions.externalId,
      named: sql<unknown>`${postAnswersOf}`,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        inArray(supportRooms.rid, [...new Set(versions.map((r) => r.rid))]),
        gt(supportActions.createdAt, (versions[0] as Waiting).createdAt),
        or(
          settlesThread,
          and(eq(supportActions.kind, 'operation'), eq(supportActions.tool, REACT_TOOL)),
        ),
      ),
    );
  const owed = await stillOwed(versions.filter(voiced), now);
  const bySession = await owedBySession(versions.filter((v) => !voiced(v)));
  const waits = (v: Waiting) =>
    !settled.some(
      (a) =>
        a.rid === v.rid &&
        a.at > v.createdAt &&
        (a.tool === REACT_TOOL
          ? a.messageId === v.messageId
          : !voiced(v) && (a.thread === v.thread || answersOfRow(a.named).includes(v.id))),
    ) && (voiced(v) ? owed.get(v.id) === false : bySession.has(v.id));
  const unheld = await firstWrittenBeforeHorizon(
    messages.filter((v) => v.every((r) => r.edit)),
    horizon,
  );
  return messages
    .filter((v) => v.every(waits) && !unheld.has((v[0] as Waiting).id))
    .map((v) => v[0] as Waiting);
}

function versionsByMessage<R extends Waiting & { edit: boolean }>(
  rows: readonly R[],
): Map<string, R[]> {
  const byMessage = new Map<string, R[]>();
  for (const r of rows) {
    const key = `${r.rid}\u0000${r.messageId}`;
    byMessage.set(key, [...(byMessage.get(key) ?? []), r]);
  }
  return byMessage;
}

async function firstWrittenBeforeHorizon(
  editsOnly: readonly (Waiting & { edit: boolean })[][],
  horizon: Date,
): Promise<Set<string>> {
  const firsts = editsOnly.map((v) => v[0] as Waiting);
  if (firsts.length === 0) return new Set();
  const earlier = await db
    .select({ roomId: supportActions.roomId, messageId: supportActions.externalId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        inArray(supportActions.roomId, [...new Set(firsts.map((f) => f.roomId))]),
        inArray(
          supportActions.externalId,
          firsts.map((f) => f.messageId),
        ),
        lte(supportActions.createdAt, horizon),
      ),
    );
  return new Set(
    firsts
      .filter((f) => earlier.some((e) => e.roomId === f.roomId && e.messageId === f.messageId))
      .map((f) => f.id),
  );
}

const voiced = (m: Waiting) => Array.isArray(m.masters) && m.masters.length > 0;

// a voiced room's owed list says what is answered, settled, acknowledged or retracted: no alarm beside it differs
async function stillOwed(rows: readonly Waiting[], now: Date): Promise<Map<string, boolean>> {
  const owed = new Map<string, boolean>();
  for (const roomId of new Set(rows.map((r) => r.roomId))) {
    for (const m of await roomMessagesOwedOn(roomId, now)) owed.set(m.id, m.acknowledged);
  }
  return owed;
}

async function owedBySession(rows: readonly Waiting[]): Promise<Set<string>> {
  const owed = new Set<string>();
  for (const roomId of new Set(rows.map((r) => r.roomId))) {
    const room = await roomById(roomId);
    if (!room) continue;
    const answers = answersOfConfig(room, await supportConfigOf(room));
    const ofRoom = rows.filter((r) => r.roomId === roomId).map((r) => ({ ...r, at: r.createdAt }));
    for (const m of await sessionOwes(roomId, ofRoom, answers)) owed.add(m.id);
  }
  return owed;
}

async function alarmOne(m: Waiting, now: Date): Promise<void> {
  const masters = voiced(m) ? (m.masters as string[]) : [m.projectId];
  const slugs = await findProjectSlugs(masters);
  const absent: string[] = [];
  for (const projectId of voiced(m) ? masters : []) {
    const why = await masterAbsence(projectId);
    if (why) absent.push(`${slugs.get(projectId) ?? projectId}: ${why}`);
  }
  const minutes = Math.floor((now.getTime() - m.createdAt.getTime()) / 60_000);
  const fact = `A message in Rocket.Chat room ${m.rid} has had no answer and no acknowledgement for ${minutes} min: message ${m.messageId} by ${m.author ?? 'a member'}, thread ${m.thread}.`;
  await claimAndWake(m, masters);
  const room = await roomById(m.roomId);
  await raiseRoomAlarm({
    projectId: room ? await noticeProjectOf(room, m.thread, voiced(m) ? masters : []) : m.projectId,
    kind: 'room-unanswered',
    key: m.id,
    title: `A chat message is unanswered: room ${m.rid}`,
    lines: [fact, ...absent.map((a) => `Nobody is there to take it: ${a}.`)],
    ask: 'Name to the owner the room and message that wait, and why where a line says why.',
  });
}

// once per message; a voiced room's owed list already names it, so its master is only woken
async function claimAndWake(m: Waiting, masters: readonly string[]): Promise<void> {
  await db.transaction(async (tx) => {
    await lockXact(tx, 'supportRoom', `${m.roomId}:unanswered:${m.id}`);
    const [held] = await tx
      .select({ id: supportActions.id })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, m.roomId),
          eq(supportActions.tool, UNANSWERED_ALARM_TOOL),
          eq(supportActions.externalId, m.id),
        ),
      )
      .limit(1);
    if (held) return;
    await insertAction(
      {
        roomId: m.roomId,
        projectId: m.projectId,
        conversationId: null,
        thread: m.thread,
        kind: 'operation',
        actorKind: 'core',
        tool: UNANSWERED_ALARM_TOOL,
        externalId: m.id,
      },
      tx,
    );
    if (voiced(m)) await wakeMasters(tx, masters, m.id);
  });
}
