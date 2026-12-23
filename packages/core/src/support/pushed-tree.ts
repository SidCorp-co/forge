import { type MessageReads, messageReadsOf } from '../conversations/index.js';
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

export async function pushedTreeOf(posts: readonly ThreadPost[]): Promise<PushedTree | null> {
  const waiting = sinceMaster(posts);
  const newest = waiting[waiting.length - 1];
  if (!newest) return null;
  const messages: PushedTree['messages'] = [];
  let last: MessageReads | null = null;
  for (const t of waiting.filter((w) => w.placed).slice(-MESSAGES_READ)) {
    const reads = await messageReadsOf(t.conversation, t.message);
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
