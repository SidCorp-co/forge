import { and, asc, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { lockXact } from '../lib/advisory-lock.js';
import { logger } from '../lib/logger.js';
import { masterServingOf, readStandDown, standDownSaid } from '../masters/index.js';
import { findProjectSlugs } from '../projects/index.js';
import { wakeMasters } from './master-voice.js';
import { roomMessagesOwedOn } from './master-voice-owed.js';
import { placedAsExchange } from './placed-exchange.js';
import { REACT_TOOL } from './react-act.js';
import { raiseRoomAlarm } from './room-alarm.js';
import { insertAction } from './store.js';
import { settlesThread } from './thread-answer.js';

// A master stood down, absent or silent is named: nobody else says why the room waits (ISS-2327).
export const UNANSWERED_ALARM_MS = 5 * 60_000;
export const UNANSWERED_HORIZON_MS = 2 * 60 * 60_000;

const UNANSWERED_TOOL = 'unanswered_alarm';

interface Waiting {
  id: string;
  roomId: string;
  projectId: string;
  rid: string;
  thread: string;
  messageId: string | null;
  author: string | null;
  masters: unknown;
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

async function unansweredSince(now: Date): Promise<Waiting[]> {
  const rows: Waiting[] = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      projectId: supportActions.projectId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      messageId: supportActions.externalId,
      author: supportActions.actorLabel,
      masters: sql<unknown>`${supportActions.output}->'voiced'->'projects'`,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        lte(supportActions.createdAt, new Date(now.getTime() - UNANSWERED_ALARM_MS)),
        gt(supportActions.createdAt, new Date(now.getTime() - UNANSWERED_HORIZON_MS)),
        sql`COALESCE((${supportActions.output}->'voiced'->>'notYours')::boolean, false) = false`,
        sql`${supportActions.input}->>'bot' IS NULL AND ${supportActions.input}->>'context' IS NULL`,
        sql`NOT ${placedAsExchange}`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  if (rows.length === 0) return [];
  const settled = await db
    .select({
      rid: supportRooms.rid,
      thread: supportActions.thread,
      tool: supportActions.tool,
      messageId: supportActions.externalId,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        inArray(supportRooms.rid, [...new Set(rows.map((r) => r.rid))]),
        gt(supportActions.createdAt, rows[0]?.createdAt as Date),
        or(
          settlesThread,
          and(eq(supportActions.kind, 'operation'), eq(supportActions.tool, REACT_TOOL)),
        ),
      ),
    );
  const owed = await stillOwed(rows.filter(voiced), now);
  return rows.filter(
    (m) =>
      (!voiced(m) || owed.has(m.id)) &&
      !settled.some(
        (a) =>
          a.rid === m.rid &&
          a.at > m.createdAt &&
          (a.tool === REACT_TOOL
            ? a.messageId === m.messageId
            : !voiced(m) && a.thread === m.thread),
      ),
  );
}

const voiced = (m: Waiting) => Array.isArray(m.masters) && m.masters.length > 0;

// a voiced room's owed list says what is answered, settled or retracted: no alarm beside it differs
async function stillOwed(rows: readonly Waiting[], now: Date): Promise<Set<string>> {
  const owed = new Set<string>();
  for (const roomId of new Set(rows.map((r) => r.roomId))) {
    for (const m of await roomMessagesOwedOn(roomId, now)) owed.add(m.id);
  }
  return owed;
}

async function masterAbsence(projectId: string): Promise<string | null> {
  const down = await readStandDown(projectId);
  if (down) return `its master is ${standDownSaid(down)}`;
  const serving = await masterServingOf(projectId);
  if (serving === 'none') return 'no master is placed for it';
  return serving === 'silent' ? "its master's box has gone silent" : null;
}

async function alarmOne(m: Waiting, now: Date): Promise<void> {
  const masters = voiced(m) ? (m.masters as string[]) : [m.projectId];
  const slugs = await findProjectSlugs(masters);
  const absent: string[] = [];
  // a session answers an unvoiced room, so no master's absence is why it waits
  for (const projectId of voiced(m) ? masters : []) {
    const why = await masterAbsence(projectId);
    if (why) absent.push(`${slugs.get(projectId) ?? projectId}: ${why}`);
  }
  const minutes = Math.floor((now.getTime() - m.createdAt.getTime()) / 60_000);
  const fact = `A message in Rocket.Chat room ${m.rid} has had no answer and no acknowledgement for ${minutes} min: message ${m.messageId ?? m.id} by ${m.author ?? 'a member'}, thread ${m.thread}.`;
  await claimAndWake(m, masters);
  await raiseRoomAlarm({
    projectId: m.projectId,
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
          eq(supportActions.tool, UNANSWERED_TOOL),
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
        tool: UNANSWERED_TOOL,
        externalId: m.id,
      },
      tx,
    );
    if (voiced(m)) await wakeMasters(tx, masters, m.id);
  });
}
