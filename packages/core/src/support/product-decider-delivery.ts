// A product question reaches the project's named product decider where they read it (REQ-136 BC-3,
// BC-4, BC-5, BC-9, ISS-1978): the project's thread of the shared operations room where they are a
// member of it, else a direct message the chat server can open, and neither is a room session: a
// master asks through the questions door and core posts the asker's own words. The decider's reply
// is the answer, recorded on the question by the project's channel agent (`question-task.ts:
// answerAsOwner`, which reads the question's named person as who owes it). Where no route reaches
// them nothing is claimed delivered: the result names the cause and who can restore a route.

import type { DecisionVenue } from '@forge/contracts/support-technical';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions, isChoiceStep } from '../db/schema-questions.js';
import { assistantSpeakerLinks, speakerLinkNamings } from '../db/schema-speaker-links.js';
import { directRoomFor } from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { holderNames } from '../permissions/index.js';
import {
  claimVenueRedelivery,
  type DeciderDelivery,
  recordDeciderDm,
  recordDeciderThread,
  settleVenueRedelivery,
} from '../questions/index.js';
import { decisionVenueOf, roomOfVenue, type VenueSaid } from './decision-venue.js';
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

/** The round as the decider reads it: the asker's own plain text where it wrote one, else its prompt, and the options. */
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
  return [
    'A product question needs your decision. Reply here with your answer:',
    words,
    ...(options ? [options] : []),
  ].join('\n\n');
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

/**
 * Put the question to the decider where the project's `decisionVenue` says, else in the shared room
 * where they read it, else a direct message. Never throws for a route that is missing: that is the result.
 */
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
          // a room post leaves no room id on the question: the ledger is what says it was put
          if (await claimVenueRedelivery(questionId, 'default')) {
            await settleVenueRedelivery(questionId, 'default', { reached: true });
          }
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
