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

/**
 * What a held decision means, said up front each turn (ISS-2118): TREE_DECISION_HOLDS cost two or three extra
 * calls in 3 of 11 measured turns because the way out sat only in the guide.
 */
export const DECISION_HOLDS_LINE =
  'If a call is refused TREE_DECISION_HOLDS, a person stated that decision and it stands: do not retry the replacement, place the message as a detail that says it disagrees, and go on.';

/** What a later turn of a session already holding the guide carries in its place. */
export const GUIDE_KEPT_LINE = `The room-receiver guide came with this session's first turn and still binds you: place every message under "Place now" by it. ${DECISION_HOLDS_LINE}`;

export interface ChannelProject {
  id: string;
  slug: string;
  name: string | null;
}

export async function receiverTurnText(
  room: RoomRow,
  owed: readonly ActionRow[],
  projects: readonly ChannelProject[],
  opening = true,
): Promise<string> {
  const guide = opening ? await getGuide(RECEIVER_GUIDE, room.projectId) : null;
  if (opening && !guide) throw new Error(`support: the guide ${RECEIVER_GUIDE} is not registered`);
  const conversations = [
    ...new Set(owed.flatMap((r) => (r.conversationId ? [r.conversationId] : []))),
  ];
  const threads = conversations.map((conversation) => {
    const rows = owed.filter((r) => r.conversationId === conversation);
    return { conversation, thread: rows[0]?.thread ?? '', rows };
  });
  const words = (m: StoredConversationMessage) =>
    `${said(m)}\n${markUntrusted(clip(m.content), { source: 'a room thread' })}`;
  const parts: string[] = [
    guide ? `${DECISION_HOLDS_LINE}\n\n${guide.body}` : GUIDE_KEPT_LINE,
    JSON.stringify({
      receiver: {
        room: room.id,
        home: room.projectId,
        projects,
        threads: threads.map((t) => ({ thread: t.thread, conversation: t.conversation })),
      },
    }),
  ];
  for (const t of threads) {
    const [state, turns] = await Promise.all([
      receiverStateOf(t.conversation),
      readMessages(t.conversation, TURNS_SHOWN),
    ]);
    const externals = new Set(t.rows.map((r) => r.externalId));
    const toPlace = turns.filter((m) => m.role === 'user' && externals.has(m.externalId));
    if (toPlace.length < t.rows.length) {
      throw new Error(
        `support: ${t.rows.length - toPlace.length} of ${t.rows.length} messages are not in thread ${t.thread}'s last ${TURNS_SHOWN} turns`,
      );
    }
    const placing = new Set(toPlace.map((m) => m.id));
    parts.push(
      JSON.stringify({ thread: t.thread, conversation: t.conversation }),
      section('Points of this thread, oldest touched first', state.points),
      section('Asks a person has not answered', state.openAsks),
      section('Decisions that stand', state.decisions),
      `Earlier turns of the thread:\n${
        turns
          .filter((m) => !placing.has(m.id))
          .map(words)
          .join('\n') || '(none)'
      }`,
      `Place now (thread ${t.thread}):\n${toPlace.map((m) => `${JSON.stringify({ place: m.id, message: m.externalId, thread: t.thread, ...carriedBy(t.rows, m) })}\n${words(m)}`).join('\n')}`,
    );
  }
  return parts.join('\n\n');
}
