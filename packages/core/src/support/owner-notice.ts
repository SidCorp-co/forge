// A notice for the project's owner that must reach the chat he reads (ISS-1855 REQ-130 BC-2, ISS-2042
// BC-6, BC-7): the bell and toast alone left it where he does not look. Core writes no word of it
// (ISS-873, `agent-is-the-voice`): it hands the channel agent the facts as a scheduled check's
// firing, the way the morning wait reminder does (`wait-reminder.ts`), and the agent answers once with
// `support.check_result`, in the reader's language and its own words, or with nothing where the record
// already settles it. One firing is handed once per `key`, by any core; a project whose technical
// channel cannot be reached is refused by name in the log, never dropped, and its bell notice stands.

import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { deliverWaiting } from './dispatch.js';
import { checkThreadOf } from './rules.js';
import { insertAction } from './store.js';
import { reminderRouteOf } from './wait-reminder.js';

export interface OwnerNotice {
  projectId: string;
  /** The kind of notice, a slug: `stale-issues`, `idle-master`, `late-promise`. */
  kind: string;
  /** What this firing is about, in facts: one line per item. Core's lines carry keys and numbers only. */
  lines: readonly string[];
  /** What the agent is asked to do with them, one paragraph. */
  ask: string;
}

/** The firing's key: the day and a short digest of its lines, so a changed set is handed again. */
const keyOf = (day: string, lines: readonly string[]) =>
  `${day}-${createHash('sha1')
    .update([...lines].sort().join('\n'))
    .digest('hex')
    .slice(0, 8)}`;

/** True where the firing was handed now; false where it was handed before, or has nowhere to go. */
export async function handOwnerNotice(
  notice: OwnerNotice,
  now: Date = new Date(),
): Promise<boolean> {
  if (notice.lines.length === 0) return false;
  const [project] = await db
    .select({ id: projects.id, slug: projects.slug, name: projects.name })
    .from(projects)
    .where(eq(projects.id, notice.projectId))
    .limit(1);
  if (!project) return false;
  const route = await reminderRouteOf(project.id);
  if (!route.ok) {
    logger.warn(
      { projectId: project.id, kind: notice.kind, code: route.refusals[0]?.code },
      'support: an owner notice has no chat to go to; its bell notice stands',
    );
    return false;
  }
  const check = `${notice.kind}-${project.slug}`;
  const thread = checkThreadOf(check, keyOf(now.toISOString().slice(0, 10), notice.lines));
  const { room } = route.value;
  const [seen] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.thread, thread),
      ),
    )
    .limit(1);
  if (seen) return false;
  const where =
    route.value.kind === 'thread'
      ? "the project's own thread of this operations room"
      : "a direct message to the project's owner";
  const row = await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread,
    kind: 'message_in',
    actorKind: 'core',
    input: {
      note: [
        `Owner notice for ${project.name} (${project.slug}).`,
        `Answer it with support.check_result { check: "${thread}", finding }: one post, in ${where}; finding null when the record already settles every line, and nothing is posted.`,
        notice.ask,
        'Lines:',
        ...notice.lines.map((l, i) => `${i + 1}. ${l}`),
      ].join('\n'),
      check,
      ownerNotice: { kind: notice.kind, lines: notice.lines },
    },
    externalId: thread,
  });
  if (!row) return false;
  await deliverWaiting(room.id).catch((err) =>
    logger.error({ err, roomId: room.id, thread }, 'support: an owner notice was not handed on'),
  );
  return true;
}
