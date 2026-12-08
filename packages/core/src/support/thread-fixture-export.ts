// The one place stored room messages are read for a replay fixture (ISS-1524, ISS-1528): inside core,
// from the room's own rows, through `threadFixtureOf`'s masking, by a step core runs itself: at a
// release that touches the room agent (`reply-replay-release.ts`) and once a day (`support.replay-export`).
// A master or a builder never runs it and never reads what it reads. The fixtures it writes live in
// core's storage (`reply-replay-store.ts`), never in git, and the threads it reads are the configuration
// list (`reply-replay-threads.ts`). The command runs the same step by hand and prints a report that names
// no message:
//   pnpm --filter @forge/core support:export-thread

import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { dbReplayStore, type ReplayStore } from './reply-replay-store.js';
import { REPLAY_THREADS, type ReplayThread } from './reply-replay-threads.js';
import type { RoomRow } from './store.js';
import { type ThreadRow, threadFixtureOf } from './thread-fixture.js';

/** A room's stored rows of one thread, looks included: the only read of stored messages for a fixture. */
export async function readThreadRows(room: RoomRow, thread: string): Promise<ThreadRow[]> {
  const rows = await db
    .select({
      kind: supportActions.kind,
      actorKind: supportActions.actorKind,
      actorKey: supportActions.actorKey,
      tool: supportActions.tool,
      input: supportActions.input,
      externalId: supportActions.externalId,
      turnId: supportActions.turnId,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        inArray(supportActions.kind, ['message_in', 'reply']),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  // a look is taken in a turn that may have been spent in another thread of the room
  const turns = [
    ...new Set(rows.flatMap((r) => (r.kind === 'reply' && r.turnId ? [r.turnId] : []))),
  ];
  const looks =
    turns.length === 0
      ? []
      : await db
          .select({
            kind: supportActions.kind,
            actorKind: supportActions.actorKind,
            actorKey: supportActions.actorKey,
            tool: supportActions.tool,
            input: supportActions.input,
            externalId: supportActions.externalId,
            turnId: supportActions.turnId,
            createdAt: supportActions.createdAt,
          })
          .from(supportActions)
          .where(
            and(
              eq(supportActions.roomId, room.id),
              eq(supportActions.kind, 'operation'),
              eq(supportActions.tool, 'look'),
              inArray(supportActions.turnId, turns),
            ),
          );
  return [...rows, ...looks];
}

export type ThreadReader = typeof readThreadRows;

export type ThreadExportStatus =
  | 'exported'
  | 'thread_not_found'
  | 'thread_in_several_rooms'
  | 'refused';

/** What one configured thread's export did, naming no message. */
export interface ThreadExportReport {
  name: string;
  status: ThreadExportStatus;
  messages: number;
  replies: number;
  redactions: Record<string, number>;
  /** Why it was not exported, by name. */
  detail: string | null;
}

const nothing = (
  t: ReplayThread,
  status: ThreadExportStatus,
  detail: string,
): ThreadExportReport => ({
  name: t.name,
  status,
  messages: 0,
  replies: 0,
  redactions: {},
  detail,
});

/**
 * Export every configured thread into core's storage, each read and masked inside this call. A thread
 * a room does not hold, or two rooms hold, or whose masking left a secret shape, is reported by its
 * configured name and writes nothing; the others are still exported.
 */
export async function exportConfiguredThreads(
  deps: { store?: ReplayStore; read?: ThreadReader; threads?: readonly ReplayThread[] } = {},
): Promise<ThreadExportReport[]> {
  const store = deps.store ?? dbReplayStore;
  const read = deps.read ?? readThreadRows;
  const out: ThreadExportReport[] = [];
  for (const t of deps.threads ?? REPLAY_THREADS) {
    try {
      const held = await store.roomsOfThread(t.thread);
      const rooms = t.room ? held.filter((r) => r.id === t.room) : held;
      if (t.room && held.length > 0 && rooms.length === 0) {
        out.push(
          nothing(
            t,
            'thread_not_found',
            `the room pinned for the configured thread ${t.name} does not hold it`,
          ),
        );
        continue;
      }
      const room = rooms[0];
      if (!room) {
        out.push(nothing(t, 'thread_not_found', `no room holds the configured thread ${t.name}`));
        continue;
      }
      if (rooms.length > 1) {
        out.push(
          nothing(
            t,
            'thread_in_several_rooms',
            `${rooms.length} rooms hold the configured thread ${t.name}; it names one`,
          ),
        );
        continue;
      }
      const fixture = threadFixtureOf({
        rows: await read(room, t.thread),
        roomKind: room.kind,
        label: t.label,
        synthetic: false,
        terms: await store.termsOf(room.projectId),
      });
      if (fixture.replies.length === 0) {
        out.push(
          nothing(
            t,
            'thread_not_found',
            `the configured thread ${t.name} holds no reply of the agent`,
          ),
        );
        continue;
      }
      await store.saveFixture({
        projectId: room.projectId,
        roomId: room.id,
        name: t.name,
        fixture,
      });
      out.push({
        name: t.name,
        status: 'exported',
        messages: fixture.messages.length,
        replies: fixture.replies.length,
        redactions: fixture.masking.redactions,
        detail: null,
      });
    } catch (err) {
      out.push(nothing(t, 'refused', err instanceof Error ? err.message : String(err)));
    }
  }
  const failed = out.filter((r) => r.status !== 'exported');
  if (failed.length > 0) {
    logger.warn(
      { threads: failed.map((r) => ({ name: r.name, status: r.status })) },
      'support: a configured replay thread was not exported',
    );
  }
  return out;
}

/** The command: the step core runs, by hand; the report names each configured thread and no message. */
async function main(): Promise<number> {
  const report = await exportConfiguredThreads();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return report.every((r) => r.status === 'exported') ? 0 : 1;
}

if (process.argv[1]?.endsWith('thread-fixture-export.ts')) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
