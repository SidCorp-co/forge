// The one place stored room messages are read for a replay fixture (ISS-1524): inside core, from the
// room's own rows, through `threadFixtureOf`'s masking. A master or a builder never runs this and never
// reads what it reads; core's operator side runs it at deploy:
//   pnpm --filter @forge/core support:export-thread <room id> <thread> <label...>
// and the fixture it prints on stdout is the redacted one (nothing else is printed there).

import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { no, type Outcome } from './outcome.js';
import { type RoomRow, roomById } from './store.js';
import { type ThreadFixture, threadFixtureOf } from './thread-fixture.js';

/**
 * Export one thread of a room from its stored rows: the only place stored messages are read for a
 * fixture, so it runs inside core (`thread-fixture-export.ts`), never through a master or a builder.
 */
export async function exportThreadFixture(
  room: RoomRow,
  thread: string,
  label: string,
): Promise<ThreadFixture> {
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
  return threadFixtureOf({
    rows: [...rows, ...looks],
    roomKind: room.kind,
    label,
    synthetic: false,
  });
}

/** The room's thread as a fixture, or the refusal naming the room that is not there. */
export async function exportRoomThread(
  roomId: string,
  thread: string,
  label: string,
): Promise<Outcome<ThreadFixture>> {
  const room = await roomById(roomId);
  if (!room) return no('SUPPORT_ROOM_UNKNOWN', '/room', `${roomId} is no room`);
  return { ok: true, value: await exportThreadFixture(room, thread, label) };
}

/** The command: `<room id> <thread> <label...>`; a refusal is printed as its envelope and exits 1. */
async function main(argv: readonly string[]): Promise<number> {
  const [roomId, thread, ...label] = argv;
  if (!roomId || !thread || label.length === 0) {
    console.error('usage: support:export-thread <room id> <thread> <label...>');
    return 2;
  }
  const out = await exportRoomThread(roomId, thread, label.join(' '));
  if (!out.ok) {
    console.error(JSON.stringify({ refusals: out.refusals }));
    return 1;
  }
  process.stdout.write(`${JSON.stringify(out.value, null, 2)}\n`);
  return 0;
}

if (process.argv[1]?.endsWith('thread-fixture-export.ts')) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
