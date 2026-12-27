// A team room's history handed to the collect path a live message takes (ISS-2327). A message
// already held is left as it is by the collect; a reply in a thread Forge opened is left to the live
// stream, which alone may consume it as an answer.

import type { ActiveConnection } from './connection-manager.js';
import type { RocketChatIncomingMessage } from './ddp-client.js';
import { decideSkip } from './inbound-gate.js';
import { roomHandlers } from './room-handlers.js';
import { buildRoutes } from './room-routing.js';
import { resolveRoomShape } from './room-shape.js';
import { subjectForThread } from './thread-registry.js';

export async function collectReadBack(
  connectionId: string,
  ac: ActiveConnection,
  rid: string,
  messages: readonly RocketChatIncomingMessage[],
): Promise<void> {
  const route = (await buildRoutes(connectionId)).get(rid);
  if (!route) return;
  const restAuth = { serverUrl: ac.serverUrl, authToken: ac.authToken, userId: ac.botUserId };
  const shape = await resolveRoomShape(restAuth, rid);
  if (!shape) return;
  for (const m of messages) {
    if (m.isBot || m.isEdited || decideSkip(m, ac.botUserId)) continue;
    if (m.tmid && (await subjectForThread({ connectionId, rid, tmid: m.tmid }))) continue;
    await roomHandlers().collect({ connectionId, ac, route, m, shape });
  }
}
