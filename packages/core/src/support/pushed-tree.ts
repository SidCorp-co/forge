import { type MessageReads, messagesReadsOf } from '../conversations/index.js';
import type { ThreadPost } from './master-thread-read.js';

const MESSAGES_READ = 5;

export interface PushedTree {
  conversation: string;
  messages: ({ message: string } & Pick<MessageReads, 'path' | 'details' | 'nextStep'>)[];
  unplaced: string[];
  openAsks: MessageReads['openAsks'];
  decisions: MessageReads['decisions'];
  leftOut?: NonNullable<MessageReads['leftOut']>;
}

function sinceMaster(posts: readonly ThreadPost[]): NonNullable<ThreadPost['tree']>[] {
  const last = posts.map((p) => p.by).lastIndexOf('master');
  const trees = (from: readonly ThreadPost[]) => from.flatMap((p) => (p.tree ? [p.tree] : []));
  const waiting = trees(posts.slice(last + 1));
  return waiting.length > 0 ? waiting : trees(posts).slice(-1);
}

/** Each placed message's reads, in the order given, each room read once for all its messages (ISS-2304). */
async function readsInOrder<T extends { conversation: string; message: string }>(
  placed: readonly T[],
): Promise<[T, MessageReads | null][]> {
  const rooms = [...new Set(placed.map((t) => t.conversation))];
  const read = new Map(
    await Promise.all(
      rooms.map(async (room) => {
        const mine = placed.filter((t) => t.conversation === room);
        const reads = await messagesReadsOf(
          room,
          mine.map((t) => t.message),
        );
        return [room, new Map(mine.map((t, i) => [t, reads[i] ?? null]))] as const;
      }),
    ),
  );
  return placed.map((t) => [t, read.get(t.conversation)?.get(t) ?? null]);
}

export async function pushedTreeOf(posts: readonly ThreadPost[]): Promise<PushedTree | null> {
  const waiting = sinceMaster(posts);
  const newest = waiting[waiting.length - 1];
  if (!newest) return null;
  const messages: PushedTree['messages'] = [];
  let last: MessageReads | null = null;
  const placed = waiting.filter((w) => w.placed).slice(-MESSAGES_READ);
  for (const [t, reads] of await readsInOrder(placed)) {
    if (!reads) continue;
    last = reads;
    messages.push({
      message: t.message,
      path: reads.path,
      details: reads.details,
      nextStep: reads.nextStep,
    });
  }
  return {
    conversation: newest.conversation,
    messages,
    unplaced: waiting.filter((w) => !w.placed).map((w) => w.message),
    openAsks: last?.openAsks ?? [],
    decisions: last?.decisions ?? [],
    ...(last?.leftOut ? { leftOut: last.leftOut } : {}),
  };
}
