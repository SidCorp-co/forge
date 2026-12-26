/**
 * Whether a routed window was somebody asking, and with which message (ISS-1088). A turn that could
 * not answer them leaves the window owed (`window-owed.ts`); core posts no line of its own in a
 * person's thread (ISS-2111 c16, ISS-875).
 */

import type { ConversationVenue } from './ports.js';
import { namesHandle } from './presence.js';
import type { StoredConversationMessage } from './store.js';

/** The message an explicit request is anchored on, by the label the transport shows for whoever asked. */
interface ExplicitAnchor {
  authorLabel: string | null;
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
  return { authorLabel: pick.authorLabel };
}

/** What the route knows about the request while the turn runs: who asked, so a failed turn leaves them owed. */
export interface RequestTrack {
  anchor: ExplicitAnchor | null;
  /** Whether the turn came back with an outcome, so a throw after it owes nothing more. */
  outcomeKnown: boolean;
}

export function newRequestTrack(): RequestTrack {
  return {
    anchor: null,
    outcomeKnown: false,
  };
}
