// A wait on the owner is put into his technical thread soon after it begins (ISS-1609, REQ-120). The
// only surfacing was the morning reminder of waits 12 hours old (`wait-reminder.ts`), so a case
// escalated to him sat unseen for 22 hours. The waits read are that reminder's own (`projectWaits`:
// the one list his Needs you holds, cases included), and each is handed once, as facts, to the agent of
// the project's technical thread by the hand-over a master's tell takes (`master-tell.ts`): a core
// `message_in` in the thread, delivered at once. Core posts nothing and writes no word of the ask: the
// agent puts it to him in its own words, or settles it where his messages already answer it. There is
// no second reminder: this one is the prompt, the morning is the repeat.

import { isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { webBaseUrl } from '../lib/web-base-url.js';
import { readProjectDocument } from '../project-config/index.js';
import { recordCaseEvent } from './case-events.js';
import { deliverWaiting } from './dispatch.js';
import { type OwnerAsked, ownerAskedIn } from './owner-wait-asked.js';
import { ALREADY_ANSWERED, NEVER_NAME_THE_HAND, READ_BEFORE_ASKING } from './room-voice.js';
import { sharedThreadOf, technicalChannelOf } from './technical-channel.js';
import { roomAuth, threadConversationOf } from './thread.js';
import { waitLine } from './wait-reminder.js';
import { projectWaits, type Wait } from './wait-reminder-waits.js';

/** How long a wait stands before it is put into the technical thread. */
export const SURFACE_AFTER_MS = 30 * 60_000;
/** How often a process looks, however often its timer runs. */
const SWEEP_EVERY_MS = 5 * 60_000;
/** The tool a surfaced wait is recorded under. */
export const OWNER_WAIT_TOOL = 'owner_wait_surface';

/** The facts the technical thread's agent is handed for one wait on the owner, and whether he was asked there. */
export function surfaceNote(wait: Wait, now: Date, asked: OwnerAsked | null = null): string {
  if (asked?.elsewhere) {
    return [
      `A wait on the owner has stood a while. He was asked it already, outside this thread: at ${asked.at}, in room ${asked.elsewhere.rid}, by message ${asked.messageId}, ${asked.replied ? 'and he has written in that thread since' : 'and no answer came there yet'}.`,
      waitLine(wait, 1, now),
      `Do not ask him again. Where his answer is on record, settle it with the act that fits (support.answer_question for a question, support.case_say for a case), citing his message; otherwise it stays held on him, and this fact can be settled with no post, naming message ${asked.messageId} as its \`answer\` at the master-settles door. ${ALREADY_ANSWERED}`,
    ].join('\n');
  }
  if (asked) {
    return [
      `A wait on the owner has stood a while. He was asked it in this thread already: at ${asked.at}, by message ${asked.messageId}, ${asked.replied ? 'and he has written in this thread since: read whether that answers it' : 'and no answer came yet'}.`,
      waitLine(wait, 1, now),
      `Do not ask him again. Where a message of his in this thread answers it, settle it with the act that fits (support.answer_question for a question, support.case_say for a case), citing his message; otherwise it stays held on him, and nothing is posted. ${ALREADY_ANSWERED}`,
    ].join('\n');
  }
  return [
    'A wait on the owner has stood a while, and no ask of it in this thread is on record: read the thread first, since an ask the record does not name may be there.',
    waitLine(wait, 1, now),
    READ_BEFORE_ASKING,
    `Where it still stands after that read and the thread holds no ask of it, put it to the owner in this thread yourself, once, in your own words and in the language he writes: what is asked, what you recommend, and its link behind your own words, never the bare address, as one post, ${NEVER_NAME_THE_HAND}, and the writer's own wording is for you, not to copy; the ask line is already in plain words, so say what it asks and leave nothing of it out. Where a message of his in this thread already answers it, settle it with the act that fits (support.answer_question for a question, support.case_say for a case), citing his message, and do not ask again. ${ALREADY_ANSWERED}`,
  ].join('\n');
}

/** The waits due to be surfaced: stood at least the window, and with a time to age them by. */
export function surfaceDue(waits: readonly Wait[], now: Date): Wait[] {
  return waits.filter(
    (w) => w.since !== null && now.getTime() - Date.parse(w.since) >= SURFACE_AFTER_MS,
  );
}

export function waitsOfTheOwner(
  waits: readonly Wait[],
  decider: string | undefined,
  owner: string | null,
): Wait[] {
  if (!decider || decider === owner) return [...waits];
  return waits.filter((w) => w.owes.length === 0 || w.owes.some((o) => o.userId !== decider));
}

/**
 * One sweep: each live project whose technical channel is its thread of the shared operations room
 * has each wait on a person that stood the window handed to that thread's agent, once per wait (the
 * hand-over's id names the wait and its start, so a later sweep, or another core, hands it nowhere).
 * Answers how many waits were handed.
 */
export async function surfaceOwnerWaits(now = new Date()): Promise<number> {
  const live = await db
    .select({ id: projects.id, slug: projects.slug, owner: projects.createdBy })
    .from(projects)
    .where(isNull(projects.archivedAt));
  let handed = 0;
  for (const project of live) {
    try {
      handed += await surfaceProject(project, now);
    } catch (err) {
      logger.error({ err, projectId: project.id }, "support: a project's waits were not surfaced");
    }
  }
  return handed;
}

async function surfaceProject(
  project: { id: string; slug: string; owner: string | null },
  now: Date,
): Promise<number> {
  // a direct message has no thread to hand facts to: its owner's morning reminder holds the wait
  const channel = await technicalChannelOf(project.id);
  if (!channel.ok || channel.value.kind !== 'thread') return 0;
  const decider = (await readProjectDocument(project.id))?.document.productDecider?.userId;
  const waits = waitsOfTheOwner(
    surfaceDue(await projectWaits(project.id, project.slug, null, now), now),
    decider,
    project.owner,
  );
  if (waits.length === 0) return 0;
  if (!webBaseUrl()) {
    logger.warn(
      { projectId: project.id, waits: waits.length },
      'support: waits on the owner have no web address to link to (CORS_ORIGINS is unset)',
    );
    return 0;
  }
  const to = await sharedThreadOf(project.id, '/ownerWait');
  if (!to.ok || to.value.kind !== 'thread') {
    logger.warn(
      { projectId: project.id },
      'support: the technical thread could not be opened for a wait on the owner',
    );
    return 0;
  }
  const { room, thread } = to.value;
  const conversation = await threadConversationOf(room, (await roomAuth(room)).namespace, thread);
  let handed = 0;
  for (const wait of waits) {
    const row = await recordCaseEvent({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: conversation.id,
      thread,
      kind: 'message_in',
      actorKind: 'core',
      tool: OWNER_WAIT_TOOL,
      input: {
        note: surfaceNote(wait, now, await ownerAskedIn(wait, { rid: room.rid, thread })),
        wait: wait.id,
        round: wait.round,
        ...(room.projectId === project.id ? {} : { for: project.id }),
      },
      externalId: `owner-wait:${wait.id}:${wait.since}`,
    });
    if (row) handed += 1;
  }
  if (handed > 0) {
    await deliverWaiting(room.id).catch((err) =>
      logger.error(
        { err, roomId: room.id, thread },
        'support: a wait on the owner was not handed on',
      ),
    );
  }
  return handed;
}

let lastSweep = 0;

/** The sweep the scheduled-checks timer runs: `surfaceOwnerWaits`, looking at most every five minutes. */
export async function sweepOwnerWaits(): Promise<number> {
  const at = Date.now();
  if (at - lastSweep < SWEEP_EVERY_MS) return 0;
  lastSweep = at;
  return surfaceOwnerWaits(new Date(at));
}
