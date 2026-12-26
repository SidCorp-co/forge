/**
 * Whether a routed window was somebody asking, and with which message (ISS-1088). A turn that could
 * not answer them leaves the window owed (`window-owed.ts`); core posts no line of its own in a
 * person's thread (ISS-2111 c16, ISS-875).
 */

import type { ConversationVenue } from './ports.js';
import { namesHandle } from './presence.js';
import type { StoredConversationMessage } from './store.js';

/** The message an explicit request is anchored on: what is marked received, and what the status threads under. */
interface ExplicitAnchor {
  /** The transport's id for the message, or null where it carried none — then nothing can be marked on it. */
  messageId: string | null;
  receivedAt: Date;
  /** The label the transport shows for whoever asked. */
  authorLabel: string | null;
  /** What they asked with. */
  text: string;
}

/**
 * Whether this window is somebody asking, and which message they asked with.
 */
export function explicitAnchor(
  venue: ConversationVenue,
  messages: readonly StoredConversationMessage[],
  handles: readonly (string | null)[],
  sentByHandle: ReadonlySet<string>,
): ExplicitAnchor | null {
  const spoken = messages.filter((m) => m.role === 'user');
  const pick =
    venue.shape === 'direct'
      ? (spoken[spoken.length - 1] ?? messages[messages.length - 1])
      : [...spoken]
          .reverse()
          .find(
            (m) =>
              handles.some((h) => namesHandle(m.content, h)) ||
              (m.replyToExternalId !== null && sentByHandle.has(m.replyToExternalId)),
          );
  if (!pick) return null;
  return {
    messageId: pick.externalId,
    receivedAt: pick.createdAt,
    authorLabel: pick.authorLabel,
    text: pick.content,
  };
}

/** What the route knows about the request while the turn runs: who asked, so a failed turn leaves them owed. */
export interface RequestTrack {
  anchor: ExplicitAnchor | null;
  venue: ConversationVenue | null;
  /** Whether the turn came back with an outcome, so a throw after it owes nothing more. */
  outcomeKnown: boolean;
}

export function newRequestTrack(): RequestTrack {
  return {
    anchor: null,
    venue: null,
    outcomeKnown: false,
  };
}
