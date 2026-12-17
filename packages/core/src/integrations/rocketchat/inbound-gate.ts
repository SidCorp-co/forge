import type { RocketChatIncomingMessage } from './ddp-client.js';

type InboundSkipReason = 'own-message' | 'system' | 'empty';

/**
 * The facts about a message that hold in any room it came from.
 */
export function decideSkip(
  msg: RocketChatIncomingMessage,
  botUserId: string,
): InboundSkipReason | null {
  if (msg.userId === botUserId) return 'own-message';
  if (msg.isSystem) return 'system';
  if (!msg.text.trim() && msg.images.length === 0 && !msg.files?.length) return 'empty';
  return null;
}

/**
 * The key a message is tracked and taken under: its id, and for an edit the id with the version of the
 * edit, so a message edited twice is taken as two versions and a redelivered frame of one is taken once
 * (ISS-1885). A room whose binding voices it by its master takes edits; every other room drops them where
 * it is handed the message (`support/inbound.ts`).
 */
export const versionedKey = (
  msg: Pick<RocketChatIncomingMessage, 'id' | 'isEdited' | 'editedAt'>,
) => (msg.isEdited && msg.editedAt ? `${msg.id}@${msg.editedAt}` : msg.id);

export interface SeenTracker {
  /** True when this id has already been taken in. Marks it otherwise. */
  (id: string): boolean;
  /**
   * Take the mark back off an id whose work did not survive.
   */
  forget(id: string): void;
}

export function createSeenTracker(cap = 1000): SeenTracker {
  const seen = new Set<string>();
  const track = (id: string) => {
    if (seen.has(id)) return true;
    seen.add(id);
    if (seen.size > cap) {
      const it = seen.values();
      for (let i = 0; i < cap / 5; i++) {
        const next = it.next();
        if (next.done) break;
        seen.delete(next.value);
      }
    }
    return false;
  };
  track.forget = (id: string) => {
    seen.delete(id);
  };
  return track;
}
