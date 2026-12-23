import {
  readMessages,
  receiverStateOf,
  type StoredConversationMessage,
} from '../conversations/index.js';
import { getGuide } from '../guides/index.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import type { ActionRow, RoomRow } from './store.js';

export const RECEIVER_GUIDE = 'room-receiver';

const TURNS_SHOWN = 30;
const TURN_CLIP = 1200;

const clip = (text: string) => (text.length > TURN_CLIP ? `${text.slice(0, TURN_CLIP)}…` : text);

const said = (m: StoredConversationMessage): string =>
  JSON.stringify({
    said: m.id,
    by: m.role === 'user' ? 'member' : m.role === 'assistant' ? "the room's agent" : 'record',
    ...(m.role === 'user' ? { person: m.authorKey, name: m.authorLabel } : {}),
    at: m.createdAt.toISOString(),
  });

const carriedBy = (owed: readonly ActionRow[], m: StoredConversationMessage) => {
  const input = owed.find((r) => r.externalId === m.externalId)?.input;
  const { images, files } = (input ?? {}) as { images?: unknown[]; files?: { name: string }[] };
  return {
    ...(images?.length ? { pictures: images.length } : {}),
    ...(files?.length ? { files: files.map((f) => f.name) } : {}),
  };
};

const section = (title: string, rows: readonly unknown[]): string =>
  `${title}:\n${rows.length ? rows.map((r) => JSON.stringify(r)).join('\n') : '(none)'}`;

export async function receiverTurnText(
  room: RoomRow,
  conversationId: string,
  owed: readonly ActionRow[],
): Promise<string> {
  const guide = await getGuide(RECEIVER_GUIDE, room.projectId);
  if (!guide) throw new Error(`support: the guide ${RECEIVER_GUIDE} is not registered`);
  const [state, turns] = await Promise.all([
    receiverStateOf(conversationId),
    readMessages(conversationId, TURNS_SHOWN),
  ]);
  const externals = new Set(owed.map((r) => r.externalId));
  const toPlace = turns.filter((m) => m.role === 'user' && externals.has(m.externalId));
  if (toPlace.length < owed.length) {
    throw new Error(
      `support: ${owed.length - toPlace.length} of ${owed.length} messages are not in the thread's last ${TURNS_SHOWN} turns`,
    );
  }
  const words = (m: StoredConversationMessage) =>
    `${said(m)}\n${markUntrusted(clip(m.content), { source: 'a room thread' })}`;
  const placing = new Set(toPlace.map((m) => m.id));
  const thread = owed[0]?.thread;
  return [
    guide.body,
    JSON.stringify({ receiver: { thread, conversation: conversationId, project: room.projectId } }),
    section('Points of this thread, oldest touched first', state.points),
    section('Asks a person has not answered', state.openAsks),
    section('Decisions that stand', state.decisions),
    `Earlier turns of the thread:\n${
      turns
        .filter((m) => !placing.has(m.id))
        .map(words)
        .join('\n') || '(none)'
    }`,
    `Place now:\n${toPlace.map((m) => `${JSON.stringify({ place: m.id, ...carriedBy(owed, m) })}\n${words(m)}`).join('\n')}`,
  ].join('\n\n');
}
