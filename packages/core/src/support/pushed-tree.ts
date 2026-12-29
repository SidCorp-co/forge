import { branchAt, type MessageReads, messagesReadsEach } from '../conversations/index.js';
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

/** The pushed tree of each thread's posts, every thread's placed messages read together (ISS-2304). */
export async function pushedTreesOf(
  threads: readonly (readonly ThreadPost[])[],
): Promise<(PushedTree | null)[]> {
  const waitingOf = threads.map(sinceMaster);
  const placedOf = waitingOf.map((w) => w.filter((t) => t.placed).slice(-MESSAGES_READ));
  const reads = await messagesReadsEach(placedOf.flat());
  return waitingOf.map((waiting, i) => {
    const newest = waiting[waiting.length - 1];
    if (!newest) return null;
    const messages: PushedTree['messages'] = [];
    let last: MessageReads | null = null;
    for (const t of placedOf[i] ?? []) {
      const read = reads.get(branchAt(t.conversation, t.message));
      if (!read) continue;
      last = read;
      messages.push({
        message: t.message,
        path: read.path,
        details: read.details,
        nextStep: read.nextStep,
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
  });
}
