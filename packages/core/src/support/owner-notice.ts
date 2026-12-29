// A notice for the project's owner that must reach the chat he reads (ISS-1855 REQ-130 BC-2, ISS-2042
// BC-6, BC-7): the bell and toast alone left it where he does not look. Core writes no word of it
// (ISS-873, `agent-is-the-voice`): it hands the channel agent the facts as a scheduled check's
// firing, the way the morning wait reminder does (`wait-reminder.ts`), and the agent answers once with
// `support.check_result`, in the reader's language and its own words, or with nothing where the record
// already settles it. One firing is handed once per `key`, by any core; a project whose technical
// channel cannot be reached is refused by name in the log, never dropped, and its bell notice stands.

import { createHash } from 'node:crypto';
import { and, desc, eq, gt, like } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';
import { supportActions } from '../db/schema-support.js';
import { findBindingWithConnectionById } from '../integrations/index.js';
import { logger } from '../lib/logger.js';
import { projectCreatorOf } from '../projects/index.js';
import { deliverWaiting } from './dispatch.js';
import { no } from './outcome.js';
import { noticeCheckOf } from './owner-notice-window.js';
import { workingRoomOf } from './project-thread.js';
import { titleWords } from './room-read-words.js';
import { checkThreadOf } from './rules.js';
import { insertAction, roomsOfProject } from './store.js';
import { ownRoomOf, reminderRouteOf } from './wait-reminder.js';
import { warmSupportRoom } from './warm.js';

export interface OwnerNotice {
  projectId: string;
  kind: string;
  lines: readonly string[];
  ask: string;
  key?: string;
  channel?: 'technical' | 'owner';
  issueIds?: readonly string[];
}

export async function ownerBellOf(projectId: string): Promise<string | null> {
  for (const room of await roomsOfProject(projectId)) {
    const pair = await findBindingWithConnectionById(room.bindingId);
    if (pair?.connection.ownerType === 'user') return pair.connection.ownerId;
  }
  return projectCreatorOf(projectId);
}

const owedLogged = new Set<string>();

/** The firing's key: the day and a short digest of its lines, so a changed set is handed again. */
const keyOf = (day: string, lines: readonly string[]) =>
  `${day}-${createHash('sha1')
    .update([...lines].sort().join('\n'))
    .digest('hex')
    .slice(0, 8)}`;

async function routeOf(
  projectId: string,
  channel: OwnerNotice['channel'],
): ReturnType<typeof reminderRouteOf> {
  if (channel !== 'owner') return reminderRouteOf(projectId);
  const own = await ownRoomOf(projectId);
  return own
    ? { ok: true, value: { kind: 'dm', room: own } }
    : no(
        'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
        '/ownerNotice',
        'no room of the project holds an agent session whose binding names the owner to write to; bind one',
      );
}

/** What handing a firing came to: handed now, or why it was not, with the refusal's own code where a route refused. */
export type NoticeHanding =
  | { handed: true }
  | { handed: false; why: 'firedBefore' | 'no-lines' | 'no-project' }
  | { handed: false; why: 'unrouted'; code: string; detail: string };

/** The tool a firing nobody could be handed is recorded under (ISS-2228). */
export const OWNER_NOTICE_UNROUTED_TOOL = 'owner_notice';

async function recordUnrouted(
  projectId: string,
  kind: string,
  slug: string,
  refusal: { code: string; detail: string },
): Promise<void> {
  const [room] = await roomsOfProject(projectId);
  if (!room) return;
  const thread = `owner-notice-unrouted:${kind}`;
  const [last] = await db
    .select({ at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'refused'),
        eq(supportActions.tool, OWNER_NOTICE_UNROUTED_TOOL),
        eq(supportActions.thread, thread),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  if (last) {
    const [handedSince] = await db
      .select({ id: supportActions.id })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.projectId, projectId),
          eq(supportActions.kind, 'message_in'),
          like(supportActions.thread, `${checkThreadOf(noticeCheckOf(kind, slug), '')}%`),
          gt(supportActions.createdAt, last.at),
        ),
      )
      .limit(1);
    if (!handedSince) return;
  }
  await insertAction({
    roomId: room.id,
    projectId,
    conversationId: null,
    thread,
    kind: 'refused',
    actorKind: 'core',
    tool: OWNER_NOTICE_UNROUTED_TOOL,
    output: { posted: false, notice: kind, code: refusal.code, detail: refusal.detail },
  });
}

/**
 * The firing `key` handed lapses where nobody answered it yet: its one result is core's, empty, so no agent is left
 * settling a notice whose lines no longer stand (FB-1727). True where it lapsed now.
 */
export async function lapseOwnerNotice(notice: {
  projectId: string;
  kind: string;
  key: string;
  why: string;
}): Promise<boolean> {
  const [project] = await db
    .select({ slug: projects.slug })
    .from(projects)
    .where(eq(projects.id, notice.projectId))
    .limit(1);
  if (!project) return false;
  const firing = createHash('sha1').update(notice.key).digest('hex').slice(0, 12);
  const thread = checkThreadOf(noticeCheckOf(notice.kind, project.slug), firing);
  const handed = await db
    .select({ roomId: supportActions.roomId, projectId: supportActions.projectId })
    .from(supportActions)
    .where(and(eq(supportActions.kind, 'message_in'), eq(supportActions.thread, thread)));
  let lapsed = false;
  for (const h of handed) {
    const row = await insertAction({
      roomId: h.roomId,
      projectId: h.projectId,
      conversationId: null,
      thread,
      kind: 'check_result',
      actorKind: 'core',
      input: { finding: null, lapsed: notice.why },
    });
    lapsed ||= row !== null;
  }
  return lapsed;
}

/** True where the firing was handed now; false where it was handed before, or has nowhere to go. */
export async function handOwnerNotice(
  notice: OwnerNotice,
  now: Date = new Date(),
): Promise<boolean> {
  return (await handOwnerNoticeOutcome(notice, now)).handed;
}

/** `handOwnerNotice`, naming why a firing was not handed: the caller records the real cause. */
export async function handOwnerNoticeOutcome(
  notice: OwnerNotice,
  now: Date = new Date(),
): Promise<NoticeHanding> {
  if (notice.lines.length === 0) return { handed: false, why: 'no-lines' };
  const [project] = await db
    .select({ id: projects.id, slug: projects.slug, name: projects.name })
    .from(projects)
    .where(eq(projects.id, notice.projectId))
    .limit(1);
  if (!project) return { handed: false, why: 'no-project' };
  let route = await routeOf(project.id, notice.channel);
  if (!route.ok && notice.channel !== 'owner') {
    const shared = await workingRoomOf(project.id);
    if (shared && !shared.sessionId) {
      await warmSupportRoom(shared.id, 'bindings').catch((err) =>
        logger.error(
          { err, roomId: shared.id },
          'owner notice: warming the operations room failed',
        ),
      );
      route = await routeOf(project.id, notice.channel);
    }
    if (
      !route.ok &&
      shared &&
      route.refusals[0]?.code === 'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE'
    ) {
      route = { ok: true, value: { kind: 'thread', room: shared } };
    }
  }
  if (!route.ok) {
    const owed = `${project.id}:${notice.kind}:${notice.key ?? ''}`;
    if (!owedLogged.has(owed)) {
      owedLogged.add(owed);
      logger.warn(
        { projectId: project.id, kind: notice.kind, code: route.refusals[0]?.code },
        'support: an owner notice is owed until its chat has a session; its bell notice stands and the sweep hands it again',
      );
    }
    const refusal = route.refusals[0] ?? { code: 'NO_ROUTABLE_SESSION', detail: 'no route' };
    await recordUnrouted(project.id, notice.kind, project.slug, refusal).catch((err) =>
      logger.error({ err, projectId: project.id }, 'owner notice: recording the failure failed'),
    );
    return { handed: false, why: 'unrouted', code: refusal.code, detail: refusal.detail };
  }
  const check = noticeCheckOf(notice.kind, project.slug);
  const firing = notice.key
    ? createHash('sha1').update(notice.key).digest('hex').slice(0, 12)
    : keyOf(now.toISOString().slice(0, 10), notice.lines);
  const thread = checkThreadOf(check, firing);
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
  if (seen) return { handed: false, why: 'firedBefore' };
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
        `Owner notice for ${titleWords(project.name, 'project')} (${project.slug}).`,
        `Answer it with support.check_result { check: "${thread}", finding } (over REST: POST /api/projects/${project.id}/support/session/check-results): one post, in ${where}; finding null only when the record already settles every line, and nothing is posted${notice.issueIds ? ': an issue Forge still counts stale is not settled, and a null is refused naming it' : ''}.`,
        notice.ask,
        'Lines:',
        ...notice.lines.map((l, i) => `${i + 1}. ${l}`),
      ].join('\n'),
      check,
      ownerNotice: {
        kind: notice.kind,
        lines: notice.lines,
        projectId: project.id,
        ...(notice.issueIds ? { issueIds: notice.issueIds } : {}),
      },
    },
    externalId: thread,
  });
  if (!row) return { handed: false, why: 'firedBefore' };
  await deliverWaiting(room.id).catch((err) =>
    logger.error({ err, roomId: room.id, thread }, 'owner notice: handing it on failed'),
  );
  return { handed: true };
}
