// The agent's one post for a morning reminder (ISS-1343): `support.check_result` on the reminder's
// firing (`wait-reminder.ts`). Its words are the agent's; core screens them as every line of the
// technical channel is screened, re-reads the project's waits first so a wait the record settled
// since the reminder was handed is never posted as waiting (refused by name, naming it), and posts it
// once: in the project's own thread of the shared operations room, or in a direct message to the
// owner (`technical-channel.ts`). A finding of null posts nothing and still takes the morning's result.

import type { ProvenMessage } from '@forge/contracts/messaging';
import { eq } from 'drizzle-orm';
import { outsideTokenScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { openDirectRoom } from '../integrations/rocketchat/index.js';
import { findProjectSlugs, projectName } from '../projects/index.js';
import { no, type Outcome } from './outcome.js';
import { projectThreadFor } from './project-thread.js';
import { screenForThread } from './screen.js';
import { insertAction, type RoomRow } from './store.js';
import { type Destination, destinationOf, postTo, technicalLine } from './technical-channel.js';
import { postInThread, roomAuth, scrubbedForRoom } from './thread.js';
import type { ReminderFiring } from './wait-reminder.js';
import { projectWaits, type Wait } from './wait-reminder-waits.js';

const TOOL = 'check_result';

/**
 * The waits a finding links that the record settled since they were handed: none may be posted. A
 * wait is named by its link, and several share one (questions asked on one issue open its page), so
 * one counts as named only where no wait still open shares its link: a post naming the open twin is
 * taken.
 */
async function settledNamed(room: RoomRow, firing: ReminderFiring, text: string): Promise<Wait[]> {
  const named = firing.waits.filter((w) => text.includes(w.link));
  if (named.length === 0) return [];
  const { namespace } = await roomAuth(room);
  // core's own re-read of the record it fired the reminder from, never fenced by the session's token
  const waits = await outsideTokenScope(() =>
    projectWaits(firing.projectId, firing.slug, namespace, new Date()),
  );
  const open = new Set(waits.map((w) => w.id));
  const openLinks = new Set(waits.map((w) => w.link));
  return named.filter((w) => !open.has(w.id) && !openLinks.has(w.link));
}

/** The morning's one result taken, or null where another already holds it. */
async function claim(room: RoomRow, check: string, finding: string | null) {
  return insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: check,
    kind: 'check_result',
    actorKind: 'session',
    input: { finding, reminder: true },
  });
}

const answered = (check: string) =>
  no<{ posted: string | null }>(
    'SUPPORT_CHECK_ANSWERED',
    '/check',
    `${check} already has its one result; a morning reminder is posted once, and nothing was posted`,
  );

/** Where a reminder's post went. */
interface Posted {
  messageId: string | null;
  conversationId: string | null;
  thread: string | null;
}

/** Give the morning's result back: its post did not go out, so the reminder can be answered again. */
async function release(claimed: { id: string }): Promise<void> {
  await db.delete(supportActions).where(eq(supportActions.id, claimed.id));
}

/**
 * Post the screened line where the firing's route says. Where it lands is resolved before the
 * morning's one result is claimed, and a post that fails gives the claim back, so a refusal or a
 * failure leaves the reminder to answer again (as `checks.ts:checkResult` does, ISS-933, ISS-1227).
 */
async function post(
  room: RoomRow,
  firing: ReminderFiring,
  check: string,
  screened: { text: string; proof: ProvenMessage },
): Promise<Outcome<{ posted: string | null }>> {
  let send: () => Promise<Outcome<Posted>>;
  if (firing.route === 'thread') {
    const thread = await projectThreadFor(room, firing.projectId);
    if (!thread.ok) {
      return no(
        'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
        '/check',
        `${firing.slug}'s own thread of ${room.rid} could not be opened (${thread.why}); nothing was posted, try again`,
      );
    }
    send = async () => {
      const posted = await postInThread({ room, thread: thread.thread, ...screened });
      return { ok: true, value: { ...posted, thread: thread.thread } };
    };
  } else {
    const to = await destinationOf(room, '/check');
    if (!to.ok) return to;
    send = async () => {
      const posted = await postTo(room, to.value, screened.text, screened.proof);
      if (!posted.ok) return posted;
      const { messageId } = posted.value;
      return { ok: true, value: { messageId, conversationId: null, thread: null } };
    };
  }
  const claimed = await claim(room, check, screened.text);
  if (!claimed) return answered(check);
  let sent: Outcome<Posted>;
  try {
    sent = await send();
  } catch (err) {
    await release(claimed);
    throw err;
  }
  if (!sent.ok) {
    await release(claimed);
    return sent;
  }
  const at = sent.value;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: at.conversationId,
    thread: check,
    kind: 'check_posted',
    actorKind: 'core',
    input: { text: screened.text, reminder: firing.projectId },
    output: { route: firing.route, rid: room.rid, thread: at.thread },
    externalId: at.messageId,
  });
  return { ok: true, value: { posted: at.messageId } };
}

/**
 * The agent's one result for a morning reminder: its words posted in the project's technical
 * channel, screened, or null and nothing posted. Refused by name, nothing posted, where it links a
 * wait the record settled since the reminder was handed.
 */
async function threadResult(
  room: RoomRow,
  check: string,
  firing: ReminderFiring,
  finding: string | null,
): Promise<Outcome<{ posted: string | null }>> {
  if (finding === null) {
    return (await claim(room, check, null))
      ? { ok: true, value: { posted: null } }
      : answered(check);
  }
  const words = await scrubbedForRoom(room, finding);
  const name =
    (await projectName(firing.projectId)) ??
    (await findProjectSlugs([firing.projectId])).get(firing.projectId) ??
    firing.slug;
  // a direct message names the project first, as every line of the owner's direct message does
  const line = firing.route === 'dm' ? technicalLine(name, words) : words;
  const admitted = await screenForThread(room, null, check, line, 'operations-reply', TOOL);
  if (!admitted.ok) return admitted;
  const settled = await settledNamed(room, firing, admitted.value.text);
  if (settled.length > 0) {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: null,
      thread: check,
      kind: 'refused',
      actorKind: 'session',
      tool: TOOL,
      input: { text: admitted.value.text },
      output: { code: 'SUPPORT_REMINDER_SETTLED', settled: settled.map((w) => w.id) },
    });
    return no(
      'SUPPORT_REMINDER_SETTLED',
      '/finding',
      `nothing was posted: the record settled ${settled.map((w) => JSON.stringify(w.ask)).join(', ')} since this reminder was handed, so it waits on nobody; leave it out and post the rest, or finding null when nothing is left`,
    );
  }
  return post(room, firing, check, admitted.value);
}

/** One direct message the agent wrote to an owner outside the thread, by their chat name. */
export interface ReminderDirect {
  to: string;
  text: string;
}

/** A direct message ready to send: its room opened and its line screened. */
interface Opened {
  to: string;
  dest: Destination;
  text: string;
  proof: ProvenMessage;
}

/**
 * The agent's direct messages to owners the reminder marked as outside its thread, resolved before
 * anything is posted: each addressee must be one the reminder marked (refused by name otherwise, so a
 * reminder never writes to a person it does not owe), their room opened, and the line screened as every
 * direct line is (named by the project first). Nothing is claimed or posted here.
 */
async function openDirects(
  room: RoomRow,
  check: string,
  firing: ReminderFiring,
  name: string,
  direct: readonly ReminderDirect[],
): Promise<Outcome<Opened[]>> {
  const outside = new Set<string>();
  for (const w of firing.waits) {
    for (const o of w.owes) {
      if (o.inThread === false && o.mention) {
        outside.add(o.mention.toLowerCase());
      }
    }
  }
  const opened: Opened[] = [];
  for (const d of direct) {
    if (!outside.has(d.to.toLowerCase())) {
      const marked = [...outside].join(', ') || 'nobody';
      return no(
        'SUPPORT_REMINDER_DIRECT_NOT_OWED',
        '/direct',
        `@${d.to} is not marked in this reminder as an owner outside its thread (marked: ${marked}), so a direct message to them is not taken and nothing was posted; an owner who reads the thread is @-mentioned in it`,
      );
    }
    const { auth } = await roomAuth(room);
    const at = await openDirectRoom(auth, d.to);
    if (!at.ok) {
      return no(
        'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
        '/direct',
        `${at.reason}, so nothing was posted to @${d.to}; leave them out and answer again`,
      );
    }
    const words = await scrubbedForRoom(room, d.text);
    const screened = await screenForThread(
      room,
      null,
      check,
      technicalLine(name, words),
      'operations-reply',
      TOOL,
    );
    if (!screened.ok) return screened;
    opened.push({
      to: d.to,
      dest: { kind: 'dm', rid: at.rid, user: d.to },
      text: screened.value.text,
      proof: screened.value.proof,
    });
  }
  return { ok: true, value: opened };
}

/**
 * The agent's result for a morning reminder: its words in the project's technical channel (or none),
 * and any direct messages to owners outside that thread. Every destination and line is resolved and
 * screened before the morning's one result is claimed, so a refusal leaves the reminder to answer
 * again; a direct message that then fails to send is named in `untold`, never retried by core.
 */
export async function reminderResult(
  room: RoomRow,
  check: string,
  firing: ReminderFiring,
  finding: string | null,
  direct: readonly ReminderDirect[] = [],
): Promise<Outcome<{ posted: string | null; told?: string[]; untold?: string[] }>> {
  let opened: Opened[] = [];
  if (direct.length > 0) {
    const name =
      (await projectName(firing.projectId)) ??
      (await findProjectSlugs([firing.projectId])).get(firing.projectId) ??
      firing.slug;
    const resolved = await openDirects(room, check, firing, name, direct);
    if (!resolved.ok) return resolved;
    opened = resolved.value;
  }
  const result = await threadResult(room, check, firing, finding);
  if (!result.ok || opened.length === 0) return result;
  const told: string[] = [];
  const untold: string[] = [];
  for (const o of opened) {
    try {
      const sent = await postTo(room, o.dest, o.text, o.proof);
      (sent.ok ? told : untold).push(o.to);
      if (sent.ok) {
        await insertAction({
          roomId: room.id,
          projectId: room.projectId,
          conversationId: null,
          thread: check,
          kind: 'check_posted',
          actorKind: 'core',
          input: { text: o.text, reminder: firing.projectId },
          output: { route: 'dm', rid: sent.value.rid, thread: null },
          externalId: sent.value.messageId,
        });
      }
    } catch {
      untold.push(o.to);
    }
  }
  return { ok: true, value: { ...result.value, told, ...(untold.length ? { untold } : {}) } };
}
