// What a door has already put in a chat room while it runs (ISS-2313): a step that fails after the send must say
// the words are out, so the caller does not post them again.

import { AsyncLocalStorage } from 'node:async_hooks';

export interface SentPost {
  rid: string;
  thread: string | null;
  messageId: string | null;
}

const ledger = new AsyncLocalStorage<SentPost[]>();

/** Notes a post the chat server took, on the ledger of the door running now, if it keeps one. */
export function noteSent(post: SentPost): void {
  ledger.getStore()?.push(post);
}

/** Runs `fn` keeping every post it sends in `sent`, which the caller reads when `fn` throws. */
export function keepingSent<T>(sent: SentPost[], fn: () => Promise<T>): Promise<T> {
  return ledger.run(sent, fn);
}
