// The morning reminder of what waits on a person (ISS-1343, owner 2026-11-19: every morning, every
// wait older than 12 hours, in each project's own thread of the shared operations room). Each morning, at
// the hour the project document's `waitReminder` names (08:00 Asia/Ho_Chi_Minh by default), core
// re-reads every wait of the project, and where any has stood 12 hours or more it hands them, once
// that day, to the agent who writes in the project's technical channel: the operations room's
// session for the project's thread there, else, only where the organization binds no shared room and
// the project names a direct message, the project's own room's session for it
// (`technical-channel.ts:technicalChannelOf`; ISS-1623: never the owner's direct message by default,
// nor beside the shared room, each refused by name). Core writes no word of the post (ISS-873):
// the agent re-reads each, leaves out what the record already settles, and answers with
// `support.check_result`, one post or none (`wait-reminder-post.ts`). A project whose waits have no
// agent to write them is refused by name, on the bell of each person they wait on, never dropped.
// A wait repeats every morning until the record settles it; there is no other timed reminder.

import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { webBaseUrl } from '../lib/web-base-url.js';
import { emitNotification } from '../notifications/index.js';
import { readProjectDocument } from '../project-config/index.js';
import { deliverWaiting } from './dispatch.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { masterVoiceOf } from './master-voice.js';
import { no, type Outcome } from './outcome.js';
import { workingRoomOf } from './project-thread.js';
import { type Refusal, refusalOf } from './refusals.js';
import { titleWords } from './room-read-words.js';
import { READ_BEFORE_ASKING } from './room-voice.js';
import { checkThreadOf } from './rules.js';
import { insertAction, type RoomRow, roomsOfProject } from './store.js';
import { technicalChannelOf } from './technical-channel.js';
import { roomAuth } from './thread.js';
import {
  chatNameKnown,
  handleOf,
  roomReaders,
  tellOutsiders,
  unnamedWayOf,
  unreachedOf,
  withReach,
} from './wait-reminder-reach.js';
import {
  ageOf,
  dueWaits,
  morningDue,
  type Ower,
  projectWaits,
  reminderOf,
  type Wait,
} from './wait-reminder-waits.js';

/** Where a project's reminder is written: the shared room's thread, or a direct message the project names where its organization binds none. */
export interface ReminderRoute {
  kind: 'thread' | 'dm';
  /** The room whose session writes it, and whose bot posts it. */
  room: RoomRow;
}

/** The firing a reminder is handed as, kept on its `message_in` so its post reads what was listed. */
export interface ReminderFiring {
  projectId: string;
  slug: string;
  route: ReminderRoute['kind'];
  waits: Wait[];
}

/** The scheduled check a project's reminder fires as: `check:waits-<slug>:<day>`. */
export const reminderCheckOf = (slug: string) => `waits-${slug}`;

/** The projects whose morning this process settled, by day, so a settled one is not read again. */
const settledToday = new Map<string, string>();

/** Forget what this process settled: a test's fresh morning. */
export function forgetSettledMornings(): void {
  settledToday.clear();
}

const PATH = '/waitReminder';

/** The project's own room holding a session and naming an owner, for a direct message. */
export async function ownRoomOf(projectId: string): Promise<RoomRow | null> {
  const rooms = (await roomsOfProject(projectId)).filter((r) => r.sessionId);
  for (const room of rooms) {
    if (grantsOf(await supportConfigOf(room)).owner) return room;
  }
  return null;
}

/** Where the project's reminder is written, or the refusal naming why it can be written nowhere. */
export async function reminderRouteOf(projectId: string): Promise<Outcome<ReminderRoute>> {
  const channel = await technicalChannelOf(projectId, PATH);
  if (!channel.ok) return channel;
  if (channel.value.kind === 'thread') {
    const shared = await workingRoomOf(projectId);
    if (!shared) {
      return no(
        'SUPPORT_TECHNICAL_CHANNEL_UNNAMED',
        PATH,
        "the project's technical channel is its thread of the operations room its organization shares, and the organization binds none; bind one, or name a direct message in the project document's `technicalChannel`",
      );
    }
    if (!shared.sessionId && !(await masterVoiceOf(shared))) {
      return no(
        'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
        PATH,
        `the operations room ${shared.rid} the organization shares holds no agent session to write the reminder; warm its session`,
      );
    }
    return { ok: true, value: { kind: 'thread', room: shared } };
  }
  const own = await ownRoomOf(projectId);
  if (!own) {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
      PATH,
      "the project's technical channel is a direct message, and no room of the project holds an agent session whose binding names the owner to write it to; bind one, or bind an operations room the organization shares",
    );
  }
  return { ok: true, value: { kind: 'dm', room: own } };
}

function owerWords(o: Ower): string {
  if (!chatNameKnown(o)) {
    return `${o.name} (no chat name known to Forge: neither an @-mention nor a direct message reaches them)`;
  }
  if (o.inThread === false) {
    return `${handleOf(o)} (not in this thread: they cannot read it, so an @-mention here reaches nobody)`;
  }
  return o.mention ? `@${o.mention}` : o.name;
}

/** One wait as the agent is handed it: the record's facts, by name, never its words for him. */
export function waitLine(w: Wait, n: number, now: Date): string {
  const owes = w.owes.map(owerWords).join(', ');
  const parts = [
    `${n}. waited ${ageOf(w.since, now)}`,
    `owed by: ${owes || 'nobody named'}`,
    `link: ${w.link}`,
  ];
  if (w.escalated) {
    parts.push('waited past 14 days: propose deferring or dropping it, recommending the defer');
  }
  // its ask and recommendation are their writer's words (a master's or a run's), framed (ISS-1425)
  const words = `asks: ${w.ask}\nrecommended: ${w.recommended ?? 'none on record'}`;
  return `${parts.join(' · ')}\n${markUntrusted(words, { source: 'the wait as its writer put it' })}`;
}

/** What teaches the agent to reach an owner the thread does not reach (ISS-1499, FB-1544), read
 * through `unreachedOf` as `direct` is: who is outside, who has no chat name known, or that none is. */
function reachLines(
  route: ReminderRoute['kind'],
  slug: string,
  waits: readonly Wait[],
  membersRead: boolean,
): string[] {
  const { outside, unnamed } = unreachedOf(waits);
  const lines: string[] = [];
  if (unnamed.size > 0) {
    const names = [...unnamed.values()].map((u) => u.ower.name).join(', ');
    lines.push(
      `Forge knows no chat name for ${names}, so no @-mention or direct message can be addressed to them, and whether they read this thread is unknown: name them plainly and leave them out of direct. They are reached by ${unnamedWayOf(slug)}.`,
    );
  }
  if (route !== 'thread') return lines;
  if (!membersRead) {
    return [
      ...lines,
      "This room's member list could not be read, so you cannot tell who reads this thread: an @-mention may reach nobody. Name each owner plainly in your post as well as @-mentioning them, and say so if you think someone is not reading it.",
    ];
  }
  const handles = [...outside.values()].map((u) => u.handle);
  if (handles.length === 0) return lines;
  return [
    ...lines,
    `An owner marked "not in this thread" never sees this thread, so a post here, an @-mention included, does not reach them: do not @-mention them in the thread. Reach each where they read with the same answer, support.check_result { check, finding, direct: [{ to: <their chat name>, text }] }: one direct message to each (to: ${handles.join(', ')}), in their language and your own words, with the wait, how long it waited, the recommended option and its link; core opens the room and posts it as it does your post. Leave them out of the thread post, or name them plainly there, and finding null when the thread has nothing left for anyone who reads it. Their Forge bell holds the wait too, as a backstop; the chat is where they read.`,
  ];
}

/** What the agent is handed: what to do, then the waits as the record holds them, oldest first. */
export function reminderNote(
  thread: string,
  project: { name: string; slug: string },
  route: ReminderRoute['kind'],
  waits: readonly Wait[],
  now: Date,
  membersRead = true,
): string {
  const where =
    route === 'thread'
      ? `the project's own thread of this operations room`
      : `a direct message to the project's owner`;
  return [
    `Morning reminder for ${titleWords(project.name, 'project')} (${project.slug}): ${waits.length} waits on a person have stood 12 hours or more.`,
    `Answer it with support.check_result { check: "${thread}", finding }: one post, in ${where}, once this morning; finding null when nothing is left to remind, and nothing is posted.`,
    `First re-read each with support.issues, support.requirements and support.releases { project: "${project.slug}" }, and leave out what the record already settles; settle it with the act that fits where you can. In the reader's language and your own words, each wait oldest first: how long it waited, its ask in one line, the recommended option, @-mention whoever owes it who reads this thread, and its link behind your own words, [what it is](link), never the bare address or an id.`,
    READ_BEFORE_ASKING,
    ...reachLines(route, project.slug, waits, membersRead),
    'A reply to it in the thread is the answer of whoever wrote it: take it as them, citing their message, with the act that fits.',
    'Waits:',
    ...waits.map((w, i) => waitLine(w, i + 1, now)),
  ].join('\n');
}

/** The firing of `thread` in `room` already recorded: one morning is handed once, by any core. */
async function fired(room: RoomRow, thread: string): Promise<boolean> {
  const [row] = await db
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
  return Boolean(row);
}

/** A morning whose waits can be written nowhere: refused by name on the bell of each person owed. */
async function tellUnreached(
  project: { id: string; name: string },
  day: string,
  waits: readonly Wait[],
  refusal: Refusal,
): Promise<void> {
  const recipients = [...new Set(waits.flatMap((w) => w.owes.map((o) => o.userId)))];
  logger.warn(
    { projectId: project.id, code: refusal.code, waits: waits.length },
    'support: a morning reminder has nowhere to go',
  );
  if (recipients.length === 0) return;
  await emitNotification({
    recipients,
    projectId: project.id,
    type: 'ops_alert',
    severity: 'warning',
    title: `${project.name}: reminder not sent`,
    body: `${waits.length} waits were not reminded in chat. ${refusal.code}: ${refusal.detail}.`,
    dedupeKey: `wait-reminder:${project.id}:${day}`,
    resolutionKey: `wait-reminder-unreached:${project.id}`,
  });
}

const NO_WEB = refusalOf(
  'SUPPORT_REMINDER_NO_WEB',
  PATH,
  'this Forge knows no address of its web app (CORS_ORIGINS is unset), so no wait has a page to link to; set CORS_ORIGINS to the web app origin',
);

/** One project's morning: handed once where it is due and anything waits, refused by name where it cannot go. */
async function fireProject(
  project: { id: string; slug: string; name: string },
  now: Date,
): Promise<boolean> {
  const day = morningDue(
    reminderOf((await readProjectDocument(project.id))?.document.waitReminder),
    now,
  );
  if (!day || settledToday.get(project.id) === day) return false;
  settledToday.set(project.id, day);
  const thread = checkThreadOf(reminderCheckOf(project.slug), day);
  const route = await reminderRouteOf(project.id);
  if (route.ok && (await fired(route.value.room, thread))) return false;
  const namespace = route.ok ? (await roomAuth(route.value.room)).namespace : null;
  const due = dueWaits(await projectWaits(project.id, project.slug, namespace, now), now);
  if (due.length === 0) return false;
  // a thread's readers are the room's members: an owner outside it is marked in the note, told
  // on their own bell, and reached by the agent in a direct message (ISS-1498, ISS-1499); a direct
  // message route is the owner's own
  const reaches = route.ok && route.value.kind === 'thread';
  const readers = reaches && route.ok ? await roomReaders(route.value.room) : null;
  const waits = reaches ? withReach(due, readers) : due;
  if (!webBaseUrl()) {
    // every wait is handed with its page's link: with no web address they would open nowhere
    await tellUnreached(project, day, waits, NO_WEB);
    return false;
  }
  if (!route.ok) {
    const [refusal] = route.refusals;
    if (refusal) await tellUnreached(project, day, waits, refusal);
    return false;
  }
  const { room, kind } = route.value;
  await tellOutsiders(project, day, waits);
  const firing: ReminderFiring = {
    projectId: project.id,
    slug: project.slug,
    route: kind,
    waits,
  };
  const row = await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread,
    kind: 'message_in',
    actorKind: 'core',
    input: {
      note: reminderNote(thread, project, kind, waits, now, !reaches || readers !== null),
      check: reminderCheckOf(project.slug),
      reminder: firing,
    },
    externalId: thread,
  });
  if (!row) return false;
  await deliverWaiting(room.id).catch((err) =>
    logger.error({ err, roomId: room.id, thread }, 'support: a morning reminder was not handed on'),
  );
  return true;
}

/**
 * The reminders sweep (a process timer, beside the channel checks): every live project whose
 * morning is due is read once that day, and its waits handed where any stood 12 hours.
 */
export async function fireWaitReminders(now = new Date()): Promise<number> {
  const live = await db
    .select({ id: projects.id, slug: projects.slug, name: projects.name })
    .from(projects)
    .where(isNull(projects.archivedAt));
  let handed = 0;
  for (const project of live) {
    try {
      if (await fireProject(project, now)) handed += 1;
    } catch (err) {
      settledToday.delete(project.id);
      logger.error({ err, projectId: project.id }, "support: a project's morning reminder failed");
    }
  }
  return handed;
}
