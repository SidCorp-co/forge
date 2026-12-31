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

const repliesIn = (rows: readonly ThreadRow[]): number =>
  rows.filter((r) => r.kind === 'reply').length;

const DAY_MS = 86_400_000;

/** A thread's rows inside its configured days; every row where it names none. */
export function rowsInDays(rows: readonly ThreadRow[], days: ReplayThread['days']): ThreadRow[] {
  if (!days) return [...rows];
  const from = Date.parse(`${days.from}T00:00:00Z`);
  const until = Date.parse(`${days.to}T00:00:00Z`) + DAY_MS;
  return rows.filter((r) => r.createdAt.getTime() >= from && r.createdAt.getTime() < until);
}

export type ThreadExportStatus = 'exported' | 'thread_not_found' | 'refused';

/** What one configured thread's export did, naming no message. */
export interface ThreadExportReport {
  name: string;
  status: ThreadExportStatus;
  messages: number;
  replies: number;
  redactions: Record<string, number>;
  /** Why it was not exported, by name; on an export, which room a thread several rooms hold was read from. */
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
 * Export every configured thread into core's storage, each read and masked here; one several rooms hold
 * is read from its pinned room, else the one holding most of its replies, as its report says. One no room
 * (or not its pinned room) holds, or left a secret shape, is named and writes nothing; the rest still export.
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
      if (rooms.length === 0) {
        out.push(nothing(t, 'thread_not_found', `no room holds the configured thread ${t.name}`));
        continue;
      }
      const readings = await Promise.all(
        rooms.map(async (r) => ({ room: r, rows: rowsInDays(await read(r, t.thread), t.days) })),
      );
      const picked = [...readings].sort(
        (a, b) =>
          repliesIn(b.rows) - repliesIn(a.rows) ||
          b.rows.length - a.rows.length ||
          a.room.id.localeCompare(b.room.id),
      )[0] as (typeof readings)[number];
      const room = picked.room;
      const several =
        rooms.length > 1
          ? `${rooms.length} rooms hold the configured thread ${t.name}; read from the one holding most of its replies (${repliesIn(picked.rows)})`
          : null;
      const fixture = threadFixtureOf({
        rows: picked.rows,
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
            `the configured thread ${t.name} holds no reply of the agent${t.days ? ` from ${t.days.from} to ${t.days.to}` : ''}`,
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
        detail: several,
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
