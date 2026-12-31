import type { DecisionVenue } from '@forge/contracts/support-technical';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { agentQuestions, isChoiceStep } from '../db/schema-questions.js';
import { assistantSpeakerLinks, speakerLinkNamings } from '../db/schema-speaker-links.js';
import { directRoomFor } from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { holderNames } from '../permissions/index.js';
import { type DeciderDelivery, recordDeciderDm, recordDeciderThread } from '../questions/index.js';
import { decisionVenueOf, roomOfVenue, type VenueSaid } from './decision-venue.js';
import { recordQuestionAskedBy } from './master-post-asks.js';
import { heldRoomsOfProject } from './rooms.js';
import type { RoomRow } from './store.js';
import { type Destination, postTo, sharedThreadOf } from './technical-channel.js';
import { roomAuth } from './thread.js';
import { readsRoom, roomReaders } from './wait-reminder-reach.js';

/** The chat ids a Forge account answers to on this chat server: its confirmed links and standing namings. */
export async function chatIdsOf(
  userId: string,
  projectId: string,
  namespace: string,
): Promise<string[]> {
  const links = await db
    .select({ id: assistantSpeakerLinks.externalId })
    .from(assistantSpeakerLinks)
    .where(
      and(
        eq(assistantSpeakerLinks.userId, userId),
        eq(assistantSpeakerLinks.source, 'rocketchat'),
        eq(assistantSpeakerLinks.externalNamespace, namespace),
      ),
    );
  const namings = await db
    .select({ id: speakerLinkNamings.externalId, projectId: speakerLinkNamings.projectId })
    .from(speakerLinkNamings)
    .where(
      and(
        eq(speakerLinkNamings.userId, userId),
        eq(speakerLinkNamings.source, 'rocketchat'),
        eq(speakerLinkNamings.externalNamespace, namespace),
        isNull(speakerLinkNamings.undoneAt),
      ),
    );
  return [
    ...new Set([
      ...links.map((l) => l.id),
      ...namings.filter((n) => n.projectId === null || n.projectId === projectId).map((n) => n.id),
    ]),
  ];
}

/**
 * The round as the decider reads it: the asker's own words alone (its plain text where it wrote one,
 * else its prompt) and the options. Core adds no heading, lead or instruction of its own: the asker
 * wrote the question in the reader's language, and what it asks is its to say (ISS-2228).
 */
export async function questionText(questionId: string): Promise<string | null> {
  const [q] = await db
    .select({ steps: agentQuestions.steps })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, questionId))
    .limit(1);
  const step = q?.steps.at(-1);
  if (!step) return null;
  const words = (step.plain?.trim() || step.prompt).trim();
  const options = isChoiceStep(step) ? step.options.map((o) => `- ${o.label}`).join('\n') : '';
  return [words, ...(options ? [options] : [])].join('\n\n');
}

async function recordDelivered(
  args: { projectId: string; questionId: string; deciderId: string },
  room: RoomRow,
  posted: { messageId: string | null; thread: string | null; rid: string },
): Promise<void> {
  if (!posted.messageId) return;
  // the question went out: a failure to record it is logged, never turned into an undelivered question
  try {
    await recordAsked(args, room, { ...posted, messageId: posted.messageId });
  } catch (err) {
    logger.error(
      { err, questionId: args.questionId },
      'support: a delivered question was not recorded as asked',
    );
  }
}

async function recordAsked(
  args: { projectId: string; questionId: string; deciderId: string },
  room: RoomRow,
  posted: { messageId: string; thread: string | null; rid: string },
): Promise<void> {
  const [user] = await db
    .select({ name: users.displayName, email: users.email })
    .from(users)
    .where(eq(users.id, args.deciderId))
    .limit(1);
  await recordQuestionAskedBy(
    args.projectId,
    args.questionId,
    posted.messageId,
    {
      roomId: room.id,
      thread: posted.thread ?? posted.messageId,
      conversationId: null,
      createdAt: new Date(),
    },
    {
      ...(user ? { to: user.name?.trim() || (user.email.split('@')[0] as string) } : {}),
      ...(posted.rid === room.rid ? {} : { rid: posted.rid }),
    },
  );
}

const failed = async (projectId: string, cause: string): Promise<DeciderDelivery> => {
  const admins = (await holderNames('project.admin', projectId)).join(', ');
  return {
    reached: false,
    cause,
    restoredBy: admins
      ? `${admins} (project admin): link or name their chat account, or add them to the project room`
      : 'a project admin: link or name their chat account, or add them to the project room',
  };
};

/** Put the question to the decider where `decisionVenue` says, else the shared room they read, else a direct message; a missing route is the result, never a throw. */
export async function deliverToDecider(args: {
  projectId: string;
  questionId: string;
  deciderId: string;
}): Promise<DeciderDelivery> {
  const { projectId, questionId, deciderId } = args;
  const text = await questionText(questionId);
  if (!text) return failed(projectId, `question ${questionId} holds no round to put`);
  const venue = await decisionVenueOf(projectId);
  const said: VenueSaid = venue ? 'named' : 'default';
  if (venue?.kind === 'thread') return deliverToThread(args, venue, text);
  await recordDeciderThread(questionId, null);
  const shared = venue ? null : await sharedThreadOf(projectId, '/product');
  const rooms: RoomRow[] = await heldRoomsOfProject(projectId);
  const anchor = shared?.ok && shared.value.kind === 'thread' ? shared.value.room : rooms[0];
  if (!anchor) {
    return failed(
      projectId,
      'the project has no chat room bound, so there is no chat to reach them in',
    );
  }
  try {
    const { namespace } = await roomAuth(anchor);
    const ids = await chatIdsOf(deciderId, projectId, namespace);
    if (ids.length === 0) {
      return failed(
        projectId,
        'the decider has no chat account linked to their Forge account on this chat server',
      );
    }
    if (shared?.ok && shared.value.kind === 'thread') {
      const readers = await roomReaders(shared.value.room);
      // an unknown member list is no proof they read it: only a known member is reached there
      if (readers !== null && ids.some((id) => readsRoom(readers, id))) {
        const to: Destination = shared.value;
        const posted = await postTo(anchor, to, text);
        if (posted.ok) {
          await recordDeciderDm(questionId, null);
          await recordDelivered(args, shared.value.room, posted.value);
          return {
            reached: true,
            via: 'room',
            where: 'the project thread of the shared room (the project names no decision venue)',
            venue: said,
          };
        }
      }
    }
    const { auth } = await roomAuth(anchor);
    let why = 'no direct room could be opened';
    for (const id of ids) {
      const direct = await directRoomFor(auth, id);
      if (!direct.ok) {
        why = direct.reason;
        continue;
      }
      const posted = await postTo(anchor, { kind: 'dm', rid: direct.rid, user: id }, text);
      if (posted.ok) {
        await recordDeciderDm(questionId, direct.rid);
        await recordDelivered(args, anchor, posted.value);
        return {
          reached: true,
          via: 'dm',
          where: venue
            ? 'a direct message, as the project names'
            : 'a direct message (the project names no decision venue)',
          venue: said,
        };
      }
    }
    await recordDeciderDm(questionId, null);
    return failed(
      projectId,
      venue
        ? `the project names a direct message and ${why}`
        : `they read no room of the project and ${why}`,
    );
  } catch (err) {
    logger.error({ err, projectId, questionId }, 'support: a product question was not delivered');
    return failed(
      projectId,
      `the chat server could not be reached: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function deliverToThread(
  args: { projectId: string; questionId: string; deciderId: string },
  venue: Extract<DecisionVenue, { kind: 'thread' }>,
  text: string,
): Promise<DeciderDelivery> {
  const { projectId, questionId, deciderId } = args;
  const named = await roomOfVenue(projectId, venue);
  if (!named.ok) return failed(projectId, named.cause);
  try {
    const { namespace } = await roomAuth(named.room);
    if ((await chatIdsOf(deciderId, projectId, namespace)).length === 0) {
      return failed(
        projectId,
        'the decider has no chat account linked to their Forge account on this chat server, so their reply in the named thread could not be recorded as theirs',
      );
    }
    const posted = await postTo(
      named.room,
      { kind: 'thread', room: named.room, thread: venue.tmid },
      text,
    );
    if (!posted.ok) {
      return failed(
        projectId,
        `the named thread ${venue.tmid} of room ${venue.rid} refused the post`,
      );
    }
    await recordDeciderDm(questionId, null);
    await recordDeciderThread(questionId, { rid: venue.rid, tmid: venue.tmid });
    if (posted.ok) await recordDelivered(args, named.room, posted.value);
    return {
      reached: true,
      via: 'room',
      where: 'the thread the project names for decisions',
      venue: 'named',
    };
  } catch (err) {
    logger.error({ err, projectId, questionId }, 'support: a product question was not delivered');
    return failed(
      projectId,
      `the chat server could not be reached: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
