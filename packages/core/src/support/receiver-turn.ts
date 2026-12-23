import {
  type ReceiverPlan,
  readMessages,
  receiverStateOf,
  type StoredConversationMessage,
} from '../conversations/index.js';
import { getGuide } from '../guides/index.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import type { ActionRow, RoomRow } from './store.js';

export const RECEIVER_GUIDE = 'room-receiver';

const INCIDENT_TEACHING =
  'A message in which a person complains about the room’s agent, in any wording, or says the answer was given already, is recorded by its "message" id: read the card of POST /api/projects/<project>/support/room-incidents.';

const TURNS_SHOWN = 30;
// a message to place is read for use (a key given in chat): whole to its bound, then a pointer
const CONTEXT_CLIP = 1200;
export const PLACE_CLIP = 16_000;

const clip = (m: StoredConversationMessage, thread: string, cap: number): string => {
  if (m.content.length <= cap) return m.content;
  const call = `support.tree {"thread":"${thread}","door":"branch","payload":{"message":"${m.id}"}}, read message.content`;
  return `${m.content.slice(0, cap)}\n[clipped: ${cap} of ${m.content.length} characters; the whole message is at ${call}]`;
};

const said = (m: StoredConversationMessage): string =>
  JSON.stringify({
    said: m.id,
    message: m.externalId,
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

export const DECISION_HOLDS_LINE =
  'If a call is refused TREE_DECISION_HOLDS, a person stated that decision and it stands: do not retry the replacement, place the message as a detail that says it disagrees, and go on.';

// a session holds the guide from its first turn: later turns carry this line instead
export const GUIDE_KEPT_LINE = `The room-receiver guide came with this session's first turn and still binds you: place every message under "Place now" by it. ${DECISION_HOLDS_LINE}`;

export const CHANGES_ONLY_LINE = (since: string): string =>
  `This turn carries only what changed since your last turn (${since}): the new messages, the points and decisions touched since, and every open ask. What your earlier turns carried still stands; a decision that stopped standing is not repeated. To read a point's branch or a message's path in full, call the tree door "branch" (by node or message); "precedents" reads the standing decisions of a kind.`;

export interface ChannelProject {
  id: string;
  slug: string;
  name: string | null;
}

export async function receiverTurnText(
  room: RoomRow,
  owed: readonly ActionRow[],
  projects: readonly ChannelProject[],
  plan: ReceiverPlan = { guide: true, since: null, threads: [] },
): Promise<{ text: string; threads: string[] }> {
  const opening = plan.guide;
  const guide = opening ? await getGuide(RECEIVER_GUIDE, room.projectId) : null;
  if (opening && !guide) throw new Error(`support: the guide ${RECEIVER_GUIDE} is not registered`);
  const conversations = [
    ...new Set(owed.flatMap((r) => (r.conversationId ? [r.conversationId] : []))),
  ];
  const threads = conversations.map((conversation) => {
    const rows = owed.filter((r) => r.conversationId === conversation);
    return { conversation, thread: rows[0]?.thread ?? '', rows };
  });
  const words = (m: StoredConversationMessage, thread: string, cap: number) =>
    `${said(m)}\n${markUntrusted(clip(m, thread, cap), { source: 'a room thread' })}`;
  const delta = (conversation: string) =>
    plan.since !== null && plan.threads.includes(conversation) ? plan.since : null;
  const parts: string[] = [
    guide ? `${DECISION_HOLDS_LINE}\n\n${guide.body}` : GUIDE_KEPT_LINE,
    ...(plan.since === null ? [] : [CHANGES_ONLY_LINE(plan.since)]),
    JSON.stringify({
      receiver: {
        room: room.id,
        home: room.projectId,
        projects,
        rid: room.rid,
        threads: threads.map((t) => ({ thread: t.thread, conversation: t.conversation })),
      },
    }),
    INCIDENT_TEACHING,
  ];
  for (const t of threads) {
    const since = delta(t.conversation);
    const [state, turns] = await Promise.all([
      receiverStateOf(t.conversation, since),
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
      section(
        since
          ? 'Points touched since your last turn, oldest touched first'
          : 'Points of this thread, oldest touched first',
        state.points,
      ),
      section('Asks a person has not answered', state.openAsks),
      section(
        since ? 'Decisions made since your last turn' : 'Decisions that stand',
        state.decisions,
      ),
      `${since ? 'Turns of the thread since your last turn' : 'Earlier turns of the thread'}:\n${
        turns
          .filter(
            (m) => !placing.has(m.id) && (since === null || m.createdAt.toISOString() > since),
          )
          .map((m) => words(m, t.thread, CONTEXT_CLIP))
          .join('\n') || '(none)'
      }`,
      `Place now (thread ${t.thread}):\n${toPlace.map((m) => `${JSON.stringify({ place: m.id, message: m.externalId, thread: t.thread, ...carriedBy(t.rows, m) })}\n${words(m, t.thread, PLACE_CLIP)}`).join('\n')}`,
    );
  }
  return { text: parts.join('\n\n'), threads: threads.map((t) => t.conversation) };
}
