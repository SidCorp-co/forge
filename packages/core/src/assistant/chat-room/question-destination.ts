// Where one owed round goes, answered from the question's own origin.
//
// Until ISS-1091 there was one answer — `roomForProject` — and a question
// raised while answering a conversation window was posted in a room the asker
// may never have been in, with its thread registered there, so the answer could
// only ever be typed by people who were not asked.
//
// What this module refuses is as load-bearing as what it resolves. A round
// whose destination cannot be worked out is REFUSED BY NAME and never widened
// back to the project's room: falling back there is what put the question in
// the wrong room in the first place, and for a round marked private it is a
// disclosure rather than a misdelivery.

import { and, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { integrationBindings, integrationConnections } from '../../db/schema.js';
import type { QuestionOrigin, QuestionStep } from '../../db/schema-questions.js';
import type {
  RocketChatBindingConfig,
  RocketChatConfig,
} from '../../integrations/rocketchat/index.js';
import {
  directRoomFor,
  namespaceFromServerUrl,
  questionThread,
  resolveRoomPostAuth,
  roomForProject,
} from '../../integrations/rocketchat/index.js';
import { grantsOf, supportConfigOf } from '../../support/grants.js';
import { projectThreadFor, sharedRoomOf } from '../../support/project-thread.js';
import { roomsOfProject } from '../../support/store.js';
import { parseRocketChatVenueId } from './port.js';

/**
 * Where a round goes, or why it goes nowhere.
 */
export type QuestionDestination =
  | {
      kind: 'room';
      connectionId: string;
      rid: string;
      /**
       * The thread to post into, where one is already fixed; null asks it in the room's thread for
       * the day's questions, or, in the asker's direct room, at its top level (ISS-873).
       */
      tmid: string | null;
      /** True where `tmid` is an anchor this round must TAKE before it posts. */
      takeAnchor: boolean;
      /** The direct room of the person whose conversation raised it, which holds no day's thread. */
      direct: boolean;
    }
  | { kind: 'unresolvable'; reason: string };

/** The shapes `postRoomMessage` raises when the room is not one this bot can post in. */
const UNREACHABLE_ROOM_ERRORS = [
  'error-not-allowed',
  'error-room-not-found',
  'error-invalid-room',
  'error-not-member',
  'unauthorized',
  'status 401',
  'status 403',
  'status 404',
];

/**
 * Is this post failure a room this bot cannot reach, rather than one to retry?
 */
export function isUnreachableRoom(err: unknown): boolean {
  const text = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (!text.includes('chat.postmessage')) return false;
  return UNREACHABLE_ROOM_ERRORS.some((needle) => text.includes(needle));
}

/** Which connection binds this room, under this project, on this server. */
async function connectionBinding(
  namespace: string,
  rid: string,
  projectId: string,
): Promise<string | null> {
  const connections = await db
    .select({ id: integrationConnections.id, config: integrationConnections.config })
    .from(integrationConnections)
    .where(
      and(
        eq(integrationConnections.provider, 'rocketchat'),
        eq(integrationConnections.active, true),
      ),
    );
  const onServer = new Set(
    connections
      .filter((row) => {
        const config = (row.config ?? {}) as RocketChatConfig;
        return Boolean(config.serverUrl) && namespaceFromServerUrl(config.serverUrl) === namespace;
      })
      .map((row) => row.id),
  );
  if (onServer.size === 0) return null;

  const bindings = await db
    .select({ connectionId: integrationBindings.connectionId, config: integrationBindings.config })
    .from(integrationBindings)
    .where(
      and(
        eq(integrationBindings.provider, 'rocketchat'),
        eq(integrationBindings.active, true),
        eq(integrationBindings.projectId, projectId),
      ),
    );
  const candidates = bindings
    .filter(
      (b) =>
        onServer.has(b.connectionId) &&
        ((b.config ?? {}) as RocketChatBindingConfig).rids?.includes(rid),
    )
    .map((b) => b.connectionId)
    .sort((a, b) => a.localeCompare(b));
  return candidates[0] ?? null;
}

interface DestinationInput {
  questionId: string;
  projectId: string;
  origin: QuestionOrigin | null;
  step: QuestionStep;
}

type ConversationOrigin = Extract<QuestionOrigin, { kind: 'conversation' }>;

export const NO_ROOM_REASON = 'no Rocket.Chat room is bound to this project';

const unresolvable = (reason: string): QuestionDestination => ({ kind: 'unresolvable', reason });
const openRoom = (connectionId: string, rid: string, direct = false): QuestionDestination => ({
  kind: 'room',
  connectionId,
  rid,
  tmid: null,
  takeAnchor: false,
  direct,
});

/**
 * Where this round goes.
 */
export async function resolveQuestionDestination(
  input: DestinationInput,
): Promise<QuestionDestination> {
  const existing = await questionThread(input.questionId);
  if (existing) {
    if (
      input.step.sensitive === true &&
      !(await isDirectRoomOf(input, existing.connectionId, existing.rid))
    ) {
      return unresolvable(
        `round ${input.step.round} is private to whoever asked, and this question is already threaded in room ${existing.rid}, which is not their direct room — one decision is one thread, so this round is not posted anywhere`,
      );
    }
    return {
      kind: 'room',
      connectionId: existing.connectionId,
      rid: existing.rid,
      tmid: existing.tmid,
      takeAnchor: false,
      direct: false,
    };
  }
  if (!input.origin) {
    const room = await roomForProject(input.projectId);
    return room ? openRoom(room.connectionId, room.rid) : unresolvable(NO_ROOM_REASON);
  }
  if (input.origin.kind === 'unresolved') return unresolvable(input.origin.reason);
  if (input.origin.kind === 'channel_gate') {
    throw new Error(
      `rocketchat.question-destination: ${input.origin.number} waits at a channel approve gate, which is decided signed in to Forge; question-ledger.ts:owedRounds never owes it to a room, so reaching here is a defect`,
    );
  }
  if (input.origin.kind === 'permission_prompt') {
    throw new Error(
      `rocketchat.question-destination: ${input.origin.session}'s permission prompt is allowed or denied signed in to Forge; question-ledger.ts:owedRounds never owes it to a room, so reaching here is a defect`,
    );
  }
  return conversationDestination(input, input.origin);
}

/** A round raised while answering a conversation goes back to the room that conversation is in. */
async function conversationDestination(
  input: DestinationInput,
  origin: ConversationOrigin,
): Promise<QuestionDestination> {
  if (origin.adapter !== 'rocketchat') {
    return unresolvable(
      `this question was asked in a ${origin.adapter} conversation, and this delivery lane posts to Rocket.Chat rooms only — it is answered where it was asked, on that surface`,
    );
  }
  const venue = parseRocketChatVenueId(origin.venueId);
  if (!venue) {
    return unresolvable(
      `the venue this question was asked in (${origin.venueId}) cannot be read as a Rocket.Chat room`,
    );
  }
  if (venue.tmid) {
    return unresolvable(
      `this question was asked while answering a Rocket.Chat thread (${venue.tmid}), and Rocket.Chat threads do not nest — a round posted there could not be told apart from the conversation it interrupts, so it is not posted`,
    );
  }
  const connectionId = await connectionBinding(venue.namespace, venue.rid, input.projectId);
  if (!connectionId) {
    return unresolvable(
      `no active Rocket.Chat connection binds room ${venue.rid} under this project any more, so the conversation this question was asked in has no route back`,
    );
  }
  if (await askedByOwner(input.projectId, origin)) {
    return ownerDestination(input);
  }
  if (input.step.sensitive === true) {
    return directDestination(input, origin, venue.namespace, connectionId);
  }
  return {
    kind: 'room',
    connectionId,
    rid: venue.rid,
    tmid: origin.anchorId,
    takeAnchor: origin.anchorId !== null,
    direct: false,
  };
}

/**
 * Is the person whose conversation raised this round the owner a binding of the project names
 * (its grant's `owner`, the chat account the server signs)?
 */
async function askedByOwner(projectId: string, origin: ConversationOrigin): Promise<boolean> {
  if (!origin.askedByKey) return false;
  for (const room of await roomsOfProject(projectId)) {
    if (grantsOf(await supportConfigOf(room)).owner === origin.askedByKey) return true;
  }
  return false;
}

/**
 * An owner's round goes to the project's own thread of the operations room its organization shares
 * (ISS-1627, owner ruling 2026-12-06: the technical channel is Forge-Communicate), never to his
 * direct message with the bot. That thread is shared, so a round marked private is refused rather
 * than disclosed there, and nothing falls back to a direct room.
 */
async function ownerDestination(input: DestinationInput): Promise<QuestionDestination> {
  if (input.step.sensitive === true) {
    return unresolvable(
      `round ${input.step.round} is private and was asked by the project's owner, whose rounds go to the project's thread of the shared operations room, which others read, and never to a direct message — it is not posted. A secret is entered by a person on the project's secrets page in Forge.`,
    );
  }
  const shared = await sharedRoomOf(input.projectId);
  if (!shared) {
    return unresolvable(
      "the owner's round goes to the project's own thread of the operations room its organization shares, and its organization binds no operations room of scope forge — bind one; the round is not posted anywhere else",
    );
  }
  const at = await projectThreadFor(shared, input.projectId);
  if (!at.ok) {
    return unresolvable(
      `the project's own thread of ${shared.rid}, the operations room its organization shares, could not be opened (${at.why}), so the owner's round is not posted`,
    );
  }
  const [binding] = await db
    .select({ connectionId: integrationBindings.connectionId })
    .from(integrationBindings)
    .where(eq(integrationBindings.id, shared.bindingId))
    .limit(1);
  if (!binding) {
    return unresolvable(
      `the operations room ${shared.rid} is bound by a binding that no longer exists, so the owner's round is not posted`,
    );
  }
  return {
    kind: 'room',
    connectionId: binding.connectionId,
    rid: shared.rid,
    tmid: at.thread,
    takeAnchor: false,
    direct: false,
  };
}

/** A private round goes to the asker's direct room, and only where that room is bound here. */
async function directDestination(
  input: DestinationInput,
  origin: ConversationOrigin,
  namespace: string,
  connectionId: string,
): Promise<QuestionDestination> {
  const auth = await resolveRoomPostAuth(connectionId, {
    source: 'rocketchat.question-destination',
    questionId: input.questionId,
  });
  if (!auth) {
    return unresolvable(
      'this round is private to whoever asked, and the connection carries no usable credentials to open a direct room with',
    );
  }
  const direct = await directRoomFor(auth, origin.askedByKey);
  if (!direct.ok) return unresolvable(direct.reason);
  const directBinding = await connectionBinding(namespace, direct.rid, input.projectId);
  if (!directBinding) {
    return unresolvable(
      `this round is private to whoever asked, and their direct room (${direct.rid}) is not among the rooms bound to this project — a reply typed there would reach nothing, so the round is not posted. Bind that room to this project, or ask this round in the open.`,
    );
  }
  return openRoom(directBinding, direct.rid, true);
}

/** Is this room the direct room of the person who asked? */
async function isDirectRoomOf(
  input: DestinationInput,
  connectionId: string,
  rid: string,
): Promise<boolean> {
  if (input.origin?.kind !== 'conversation') return false;
  if (await askedByOwner(input.projectId, input.origin)) return false;
  const auth = await resolveRoomPostAuth(connectionId, {
    source: 'rocketchat.question-destination',
    questionId: input.questionId,
  });
  if (!auth) return false;
  const direct = await directRoomFor(auth, input.origin.askedByKey);
  return direct.ok && direct.rid === rid;
}
