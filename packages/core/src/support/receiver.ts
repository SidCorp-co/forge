import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { fencedSessionCredential } from '../agent-sessions/index.js';
import {
  type RoomReceiverEnd,
  startRoomReceiverTurn,
  widenConversationScope,
} from '../conversations/index.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { forgeReads } from '../integrations/index.js';
import { logger } from '../lib/logger.js';
import { readContentLanguage } from '../project-config/index.js';
import { deliverWaiting, SUPPORT_SESSION_GRANT } from './dispatch.js';
import { raisedByWaitOf } from './hold-waiter-owed.js';
import { mastersOfVoicedRoom, masterVoiceOf, wakeMasters } from './master-voice.js';
import { candidatesOfChatRoom } from './master-voice-reach.js';
import { answererIn } from './one-answerer.js';
import { answererAfterPlacement } from './one-answerer-placed.js';
import { offerUnplacedBacklog } from './receiver-backlog.js';
import { receiverDown, receiverEndCause } from './receiver-cause.js';
import {
  notStartedBoundMs,
  replaceFailed,
  settleFailedHandled,
  splitOverdue,
} from './receiver-retry.js';
import {
  claimForReceiver,
  heldPast,
  moveReceived,
  pendingRooms,
  promoteQueued,
  RECEIVER_HOLD_MS,
  receiverMarkOf,
  receiverOverdue,
  receivingRows,
} from './receiver-state.js';
import { receiverTurnText } from './receiver-turn.js';
import { wakeTargetsOf } from './receiver-wake.js';
import { type ActionRow, insertAction, type RoomRow, roomById } from './store.js';
import { treeFactsOf } from './tree-facts.js';

export const RECEIVER_TRIES = 2;
export const RECEIVER_WAIT_MS = 3 * 60_000;
/** The window the room health line reads failed messages over (`health.ts:unplacedByReceiverOf`). */
const UNPLACED_WINDOW_MS = 2 * 60 * 60_000;
export const RECEIVER_FAILED_TOOL = 'receiver_failed';

const keyOf = (r: ActionRow) => `${r.conversationId}|${r.externalId}`;
const fromBacklog = (r: ActionRow) =>
  typeof (r.output as { receiver?: { backlogTries?: number } } | null)?.receiver?.backlogTries ===
  'number';

async function factsOf(rows: readonly ActionRow[]) {
  return treeFactsOf(
    rows.flatMap((r) =>
      r.conversationId && r.externalId
        ? [{ conversation: r.conversationId, external: r.externalId }]
        : [],
    ),
  );
}

async function placedAmong(rows: readonly ActionRow[]): Promise<Set<string>> {
  const facts = await factsOf(rows);
  return new Set(rows.filter((r) => facts.get(keyOf(r))?.placed).map((r) => r.id));
}

async function channelConversationOf(roomId: string): Promise<string | null> {
  const [first] = await db
    .select({ id: supportActions.conversationId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNotNull(supportActions.conversationId),
      ),
    )
    .orderBy(asc(supportActions.createdAt), asc(supportActions.id))
    .limit(1);
  return first?.id ?? null;
}

const voicedProjectsOf = (r: ActionRow): string[] =>
  (r.output as { voiced?: { projects?: string[] } } | null)?.voiced?.projects ?? [];

const isVoicedRow = (r: ActionRow): boolean =>
  Boolean((r.output as { voiced?: unknown } | null)?.voiced);

async function handOn(
  room: RoomRow,
  rows: readonly ActionRow[],
  as: { state: 'placed' } | { state: 'failed'; cause: string; down?: boolean },
): Promise<void> {
  const facts = as.state === 'placed' ? await factsOf(rows) : new Map();
  const reach = as.state === 'placed' ? await ownProjectsOf(room) : [];
  const targetsOf = (r: ActionRow) =>
    wakeTargetsOf(facts.get(keyOf(r))?.projects ?? [], reach, voicedProjectsOf(r));
  const heldFor = await waitsOnExchangeAuthors(
    rows.filter((r) => facts.get(keyOf(r))?.exchange),
    targetsOf,
  );
  const moved = await db.transaction(async (tx) => {
    const taken = await moveReceived(
      tx,
      rows.map((r) => r.id),
      as.state === 'failed' ? { ...as, down: as.down ?? false } : as,
    );
    for (const r of taken) {
      if (fromBacklog(r)) continue;
      // an exchange between people wakes no master (ISS-2207) but one whose hold or promise waits on its author (ISS-2288 c179)
      if (facts.get(keyOf(r))?.exchange) {
        await wakeMasters(tx, heldFor.get(r.id) ?? [], r.id);
        continue;
      }
      const placedOn = facts.get(keyOf(r))?.projects ?? [];
      const wake = targetsOf(r);
      const named = placedOn.some((p: string) => reach.includes(p)) ? wake : [];
      if (named.length > 0 && isVoicedRow(r)) {
        // the placed projects are the voiced ones and the answerer follows them: one fact (ISS-2193)
        const answerer = answererAfterPlacement(answererIn(r.output), named);
        const voiced = sql`jsonb_set(${supportActions.output}, '{voiced}', (${supportActions.output}->'voiced') || ${JSON.stringify({ projects: named, basis: 'placed' })}::jsonb)`;
        await tx
          .update(supportActions)
          .set({
            output: answerer
              ? sql`jsonb_set(${voiced}, '{answerer}', ${JSON.stringify(answerer)}::jsonb)`
              : voiced,
          })
          .where(eq(supportActions.id, r.id));
      }
      await wakeMasters(tx, wake, r.id);
    }
    return taken;
  });
  if (moved.length === 0) return;
  if (as.state === 'failed') {
    for (const thread of new Set(moved.map((r) => r.thread))) {
      const ofThread = moved.filter((r) => r.thread === thread);
      logger.error(
        { roomId: room.id, thread, messages: ofThread.length, cause: as.cause },
        'support: the receiver placed nothing for a room message; it goes on unplaced',
      );
      await insertAction({
        roomId: room.id,
        projectId: room.projectId,
        conversationId: ofThread[0]?.conversationId ?? null,
        thread,
        kind: 'refused',
        actorKind: 'core',
        tool: RECEIVER_FAILED_TOOL,
        input: { messages: ofThread.map((r) => r.id) },
        output: { code: 'RECEIVER_FAILED', cause: as.cause, posted: false },
      });
    }
  }
  if (moved.some((r) => !isVoicedRow(r))) await deliverWaiting(room.id);
}

async function waitsOnExchangeAuthors(
  rows: readonly ActionRow[],
  targetsOf: (r: ActionRow) => string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const project of new Set(rows.flatMap(targetsOf))) {
    const raised = await raisedByWaitOf(
      project,
      rows.filter((r) => targetsOf(r).includes(project)),
    );
    for (const id of raised) out.set(id, [...(out.get(id) ?? []), project]);
  }
  return out;
}

// the receiver is offered every project of the chat room (candidatesOfChatRoom), so a placement on any of them is honoured
async function ownProjectsOf(room: RoomRow): Promise<string[]> {
  const voice = await masterVoiceOf(room);
  if (!voice) return [];
  const own = await mastersOfVoicedRoom(room, voice);
  const offered = await candidatesOfChatRoom(room);
  return [...new Set([...own, ...offered.map((c) => c.id)])];
}

// no box or a busy turn waits, spending no attempt (a backlog try is given back, FB-1577); a refused dispatch spends one
async function handOnNotStarted(
  room: RoomRow,
  owed: readonly ActionRow[],
  started: { reason: string; detail: string },
  now: Date,
): Promise<void> {
  const cause = `${started.reason}: ${started.detail}`;
  const waits = started.reason === 'no-device' || started.reason === 'in-flight';
  const spent = (r: ActionRow) =>
    waits
      ? !fromBacklog(r) &&
        now.getTime() - r.createdAt.getTime() >= notStartedBoundMs(RECEIVER_WAIT_MS, RECEIVER_TRIES)
      : (receiverMarkOf(r.output)?.attempt ?? 0) >= RECEIVER_TRIES;
  await handOn(room, owed.filter(spent), {
    state: 'failed',
    cause,
    down: started.reason === 'no-device',
  });
  for (const r of owed.filter((row) => !spent(row))) {
    const mark = receiverMarkOf(r.output);
    const attempt = mark?.attempt ?? 1;
    const tries = mark?.backlogTries ?? 0;
    const back = waits && fromBacklog(r) ? { backlogTries: Math.max(tries - 1, 0) } : {};
    await db.transaction((tx) =>
      moveReceived(tx, [r.id], {
        state: 'pending',
        cause,
        attempt: waits ? attempt - 1 : attempt,
        ...back,
      }),
    );
  }
}

export async function receiveChannel(roomId: string, now: Date = new Date()): Promise<void> {
  const room = await roomById(roomId);
  if (!room) return;
  await promoteQueued(roomId);
  const rows = await claimForReceiver(roomId);
  if (rows.length === 0) return;
  const placed = await placedAmong(rows);
  await handOn(
    room,
    rows.filter((r) => placed.has(r.id)),
    { state: 'placed' },
  );
  const owed = rows.filter((r) => !placed.has(r.id));
  if (owed.length === 0) return;
  let failed: string | null = null;
  try {
    const [project] = await forgeReads().projectsByIds([room.projectId]);
    if (!project) throw new Error(`support: room ${room.id}'s project ${room.projectId} is gone`);
    const channel = await channelConversationOf(room.id);
    if (!channel) throw new Error(`support: room ${room.id} has no recorded thread to receive in`);
    const candidates = await candidatesOfChatRoom(room);
    for (const conversation of new Set(
      owed.flatMap((r) => (r.conversationId ? [r.conversationId] : [])),
    ))
      await widenConversationScope(
        conversation,
        candidates.map((c) => c.id),
      );
    const started = await startRoomReceiverTurn({
      conversationId: channel,
      project: { id: project.id, slug: project.slug },
      principalUserId: room.principalUserId,
      receiver: { roomId: room.id, actions: owed.map((r) => r.id) },
      language: await readContentLanguage(project.id),
      message: (plan, language) =>
        receiverTurnText(
          room,
          owed,
          candidates.map((c) => ({ id: c.id, slug: c.slug, name: c.name })),
          plan,
          language,
        ),
      credential: (sessionId, deviceId) =>
        fencedSessionCredential({
          sessionId,
          deviceId,
          userId: room.principalUserId,
          projectId: room.projectId,
          permissions: SUPPORT_SESSION_GRANT,
        }),
    });
    if (!started.started) {
      await handOnNotStarted(room, owed, started, now);
      return;
    }
  } catch (err) {
    logger.error({ err, roomId }, 'support: a receiver turn could not start');
    failed = `the receiver turn could not start: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (failed) await handOn(room, owed, { state: 'failed', cause: failed });
}

export async function releaseHeld(now: Date = new Date()): Promise<void> {
  const late = await heldPast(new Date(now.getTime() - RECEIVER_HOLD_MS));
  for (const roomId of new Set(late.map((r) => r.roomId))) {
    const ofRoom = late.filter((r) => r.roomId === roomId);
    await db.transaction(async (tx) => {
      for (const r of ofRoom) await wakeMasters(tx, voicedProjectsOf(r), r.id);
    });
    if (ofRoom.some((r) => !isVoicedRow(r))) await deliverWaiting(roomId);
  }
}

export function releaseAfterHold(roomId: string): void {
  const timer = setTimeout(
    () =>
      void releaseHeld().catch((err) =>
        logger.error({ err, roomId }, 'support: releasing the held messages failed'),
      ),
    RECEIVER_HOLD_MS + 250,
  );
  timer.unref();
}

export async function onReceiverEnded(end: RoomReceiverEnd): Promise<void> {
  const room = await roomById(end.receiver.roomId);
  if (!room) return;
  const rows = await receivingRows(end.receiver.actions);
  const placed = await placedAmong(rows);
  await handOn(
    room,
    rows.filter((r) => placed.has(r.id)),
    { state: 'placed' },
  );
  const cause = receiverEndCause(end);
  const down = receiverDown(end);
  const left = rows.filter((r) => !placed.has(r.id));
  const spent = (r: ActionRow) => (receiverMarkOf(r.output)?.attempt ?? 0) >= RECEIVER_TRIES;
  await handOn(room, left.filter(spent), { state: 'failed', cause, down });
  const again = left.filter((r) => !spent(r)).map((r) => r.id);
  if (again.length > 0) {
    await db.transaction((tx) => moveReceived(tx, again, { state: 'pending', cause, down }));
  }
  const next = setTimeout(
    () =>
      void receiveChannel(room.id).catch((err) =>
        logger.error(
          { err, roomId: room.id },
          'support: the channel was not received after a turn',
        ),
      ),
    250,
  );
  next.unref();
}

export async function receiveOwed(now: Date = new Date()): Promise<void> {
  await releaseHeld(now);
  await settleFailedHandled(now, UNPLACED_WINDOW_MS).catch((err) =>
    logger.error({ err }, 'support: failed messages answered or placed since were not settled'),
  );
  await replaceFailed(now, UNPLACED_WINDOW_MS, RECEIVER_WAIT_MS).catch((err) =>
    logger.error({ err }, 'support: failed messages were not put back to the receiver'),
  );
  await offerUnplacedBacklog(now, UNPLACED_WINDOW_MS, RECEIVER_WAIT_MS).catch((err) =>
    logger.error({ err }, "support: a quiet thread's unplaced messages were not offered again"),
  );
  const late = await receiverOverdue(new Date(now.getTime() - RECEIVER_WAIT_MS));
  for (const roomId of new Set(late.map((r) => r.roomId))) {
    const room = await roomById(roomId);
    if (!room) continue;
    const ofRoom = late.filter((r) => r.roomId === roomId);
    const cause = `no receiver turn ended within ${RECEIVER_WAIT_MS / 60_000} min`;
    // a turn that timed out with its session reaped is tried again once a session is placed (ISS-2190)
    const { again, spent } = splitOverdue(ofRoom, RECEIVER_TRIES);
    await handOn(room, spent, { state: 'failed', cause, down: true });
    if (again.length > 0) {
      await db.transaction((tx) =>
        moveReceived(
          tx,
          again.map((r) => r.id),
          { state: 'pending', cause },
        ),
      );
    }
  }
  for (const roomId of await pendingRooms()) {
    await receiveChannel(roomId, now).catch((err) =>
      logger.error({ err, roomId }, 'support: a waiting message was not received'),
    );
  }
}
