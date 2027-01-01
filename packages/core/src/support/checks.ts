import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { readersOfConfig, supportConfigOf } from './grants.js';
import { noticeStandingRefusal } from './notice-standing.js';
import { no, type Outcome } from './outcome.js';
import { withoutAskTail } from './owner-ask-store.js';
import { isWindowedNotice, postedThatDay } from './owner-notice-window.js';
import { noContentRefusal } from './post-content.js';
import { reportThreadFor } from './report-thread.js';
import { screenForThread } from './screen.js';
import { insertAction, type RoomRow } from './store.js';
import { postInThread, scrubbedForRoom, topLevelThreadOf } from './thread.js';
import type { ReminderFiring } from './wait-reminder.js';
import { type ReminderDirect, reminderResult } from './wait-reminder-post.js';

/** `YYYY-MM-DD` and `HH:MM` of `now` in UTC. */
function _utcParts(now: Date): { day: string; time: string } {
  const iso = now.toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** The firing a result names, in this room: a message core wrote under that check thread. */
export async function firingOf(room: RoomRow, thread: string): Promise<boolean> {
  return (await firingInput(room, thread)) !== null;
}

/** What core wrote when the check fired, or null where no check fired as `thread` in this room. */
async function firingInput(
  room: RoomRow,
  thread: string,
): Promise<{
  reminder?: ReminderFiring;
  ownerNotice?: { projectId?: string; kind?: string; lines?: string[] };
} | null> {
  const [row] = await db
    .select({ id: supportActions.id, input: supportActions.input })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        eq(supportActions.thread, thread),
      ),
    )
    .limit(1);
  return row
    ? ((row.input ?? {}) as {
        reminder?: ReminderFiring;
        ownerNotice?: { projectId?: string; kind?: string; lines?: string[] };
      })
    : null;
}

/**
 * The thread a finding goes in: the project's own of a shared operations room (ISS-933), else the
 * room's report thread, opened now where none stands (ISS-1227); never the top level. A room with
 * neither refuses by name. An owner notice's finding goes in the thread of the project it is for.
 */
async function findingThreadOf(
  room: RoomRow,
  finding: string,
  forProject?: string,
): Promise<Outcome<string>> {
  const own = await topLevelThreadOf(room, forProject);
  if (!own.ok) return own;
  if (own.value) return { ok: true, value: own.value };
  return reportThreadFor(room, [finding], { named: false });
}

/** A finding refused for want of a thread, recorded on the check's firing; nothing was posted. */
async function recordUnposted(
  room: RoomRow,
  check: string,
  out: { ok: false; refusals: { code: string; detail: string }[] },
): Promise<void> {
  const [refusal] = out.refusals;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: check,
    kind: 'refused',
    actorKind: 'core',
    tool: 'check_result',
    output: { code: refusal?.code, detail: refusal?.detail, posted: false },
  });
}

export type CheckMaster = { userId: string; projectId: string };

const masterAnswer = (room: RoomRow, master: CheckMaster | undefined, text: string) =>
  master
    ? {
        tool: 'master_post',
        input: {
          text,
          by: master.userId,
          ...(room.projectId === master.projectId ? {} : { for: master.projectId }),
        },
      }
    : { input: { text } };

/**
 * The agent's one result for one firing of a check: a finding is posted as one message in the
 * room's report thread (`findingThreadOf`), screened for its readers; none posts nothing. A second
 * result for the same firing is refused, the first already holding the firing's one result.
 */
export async function checkResult(
  room: RoomRow,
  input: {
    check: string;
    finding: string | null;
    direct?: ReminderDirect[] | undefined;
    master?: CheckMaster;
  },
): Promise<Outcome<{ posted: string | null; told?: string[]; untold?: string[] }>> {
  const empty =
    (input.finding !== null ? noContentRefusal(input.finding, '/finding') : null) ??
    (input.direct ?? []).reduce<Outcome<never> | null>(
      (found, d, i) => found ?? noContentRefusal(d.text, `/direct/${i}/text`),
      null,
    );
  if (empty) return empty;
  const firing = await firingInput(room, input.check);
  if (!firing) {
    return no(
      'SUPPORT_CHECK_UNKNOWN',
      '/check',
      `no scheduled check fired as ${input.check} in this group; answer the check thread you were handed`,
    );
  }
  // a morning reminder posts in its project's technical channel (ISS-1343)
  if (firing.reminder)
    return reminderResult(room, input.check, firing.reminder, input.finding, input.direct ?? []);
  if (input.direct) {
    return no(
      'SUPPORT_REMINDER_DIRECT_NOT_OWED',
      '/direct',
      'a direct message is taken by a morning reminder only, to an owner it marks as not in the thread; this check takes a finding alone, and nothing was posted',
    );
  }
  if (input.finding === null) {
    const standing = await noticeStandingRefusal(room.rid, input.check, null);
    if (standing) return standing;
  }
  const config = await supportConfigOf(room);
  const heldBack =
    input.finding !== null &&
    firing.ownerNotice?.kind !== undefined &&
    isWindowedNotice(firing.ownerNotice.kind) &&
    (await postedThatDay(input.check));
  const finding =
    input.finding === null || heldBack ? null : await scrubbedForRoom(room, input.finding);
  // screened before the firing's one result is taken, so a finding the screen refuses can be rewritten
  const door = readersOfConfig(room, config) === 'team' ? 'operations-reply' : 'support-reply';
  const admitted =
    finding === null
      ? null
      : await screenForThread(
          room,
          null,
          input.check,
          finding,
          door,
          'check_result',
          null,
          [],
          input.master ? 'master' : 'session',
          // an ask's id and settling call are no figure the notice handed (ISS-2288 c180)
          firing.ownerNotice?.lines?.map(withoutAskTail),
        );
  if (admitted && !admitted.ok) return admitted;
  // where the finding lands, read before the firing's one result is claimed: a room with no thread
  // to take it refuses, recorded on the check, and the check can still be answered (ISS-933, ISS-1227)
  const to = admitted
    ? await findingThreadOf(room, admitted.value.text, firing.ownerNotice?.projectId)
    : null;
  if (to && !to.ok) {
    await recordUnposted(room, input.check, to);
    return to;
  }
  const claimed = await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: input.check,
    kind: 'check_result',
    actorKind: 'session',
    input: { finding },
  });
  if (!claimed) {
    return no(
      'SUPPORT_CHECK_ANSWERED',
      '/check',
      `${input.check} already has its one result; a check posts at most one finding, and nothing was posted`,
    );
  }
  if (!admitted || !to) return { ok: true, value: { posted: null } };
  const posted = await postInThread({
    room,
    thread: to.value,
    text: admitted.value.text,
    proof: admitted.value.proof,
  });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: posted.conversationId,
    thread: input.check,
    kind: 'check_posted',
    actorKind: 'core',
    ...masterAnswer(room, input.master, admitted.value.text),
    externalId: posted.messageId,
  });
  return { ok: true, value: { posted: posted.messageId } };
}
