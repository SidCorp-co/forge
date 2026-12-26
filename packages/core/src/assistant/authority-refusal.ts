/**
 * What a room is told when nobody can be answered as, once: a chat room its agent's line or
 * nothing (ISS-2111 c16), a web page the refusal by name; the detail stays on the window's record.
 */

import {
  type ConversationVenue,
  type ConversationWindowRow,
  codeAuthored,
  conversationTransport,
  doorOf,
  recordDeliveredReply,
  reserveDelivery,
  type ScreenedMessage,
  type WindowClaim,
} from '../conversations/index.js';
import { logger } from '../lib/logger.js';
import type { RoutedWindow, RouteWindowArgs } from './route-window.js';
import { voicedRefusal } from './voiced-refusal.js';

export interface RefusedSpeaker {
  authorKey: string | null;
  authorLabel: string | null;
  said?: string | undefined;
}

/**
 * Refuse a turn by name, durably and at most once: a speaker linked to nobody, or one the
 * turn may not act as (`credentials/turn-credential.ts`).
 */
export async function refuseAuthority(
  args: RouteWindowArgs,
  venue: ConversationVenue,
  window: ConversationWindowRow,
  deliveryKey: string,
  claim: WindowClaim,
  speaker?: RefusedSpeaker,
  refusal?: { code: string; message: string },
): Promise<RoutedWindow> {
  const who = speaker ?? { authorKey: null, authorLabel: null };
  const record =
    refusal?.message ?? (await args.refusalFor?.(who)) ?? 'the speaker is linked to no Forge user';
  const detail = { reason: refusal?.code ?? 'SPEAKER_UNLINKED', refusal: record };
  const transport = conversationTransport(venue.adapter);
  if (!transport) return { decision: 'authority-refused', detail: { ...detail, told: false } };
  const message: ScreenedMessage | null =
    venue.adapter === 'web'
      ? refusal
        ? codeAuthored(refusal.message)
        : null
      : await voicedRefusal({
          projectId: window.projectId,
          code: refusal?.code ?? null,
          said: who.said ?? '',
        });
  if (!message) {
    logger.warn(
      { windowId: window.id, adapter: venue.adapter, reason: detail.reason },
      'conversations: a refused speaker was told nothing; core posts no line of its own in a room',
    );
    return { decision: 'authority-refused', detail: { ...detail, told: false } };
  }
  if (!(await reserveDelivery(window.id, claim))) {
    return { decision: 'undetermined', detail: { ...detail, superseded: true } };
  }
  try {
    const receipt = await transport.deliver(venue, message);
    await recordDeliveredReply({
      conversationId: window.conversationId,
      projectId: window.projectId,
      text: message.text,
      receipt,
      door: doorOf(message),
      deliveryKey,
      decision: 'authority-refused',
    });
    return { decision: 'authority-refused', detail: { ...detail, told: true } };
  } catch (err) {
    logger.error(
      { err, windowId: window.id, adapter: venue.adapter, externalId: venue.externalId },
      'conversations: the authority refusal could not be delivered',
    );
    return { decision: 'undetermined', detail: { ...detail, told: false, attempted: true } };
  }
}
