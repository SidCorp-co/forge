/** `POST /api/agent-sessions/:id/live`: what a running turn produces, fanned out unstored; only a `compacted` item stamps a receiver session (ISS-2118). */

import { agentSessionLiveBatchSchema } from '@forge/contracts/agent-session-live';
import { CONVERSATION_AGENT_MARKER } from '@forge/contracts/agent-sessions';
import { Hono } from 'hono';
import type { AuthVars } from '../middleware/auth.js';
import { forbidden } from '../middleware/route-errors.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { broadcastLive } from './broadcast.js';
import { DEVICE_OWN } from './declarations.js';
import { assertDeviceOwnsSession, idParamSchema, loadSessionOr404 } from './session-access.js';
import { markReceiverCompacted } from './writes.js';

export function conversationOfSession(metadata: unknown): string | null {
  const marker = (metadata as Record<string, unknown> | null)?.[CONVERSATION_AGENT_MARKER];
  const id = (marker as { conversationId?: unknown } | null | undefined)?.conversationId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export const agentSessionLiveRoutes = new Hono<{ Variables: AuthVars }>();

agentSessionLiveRoutes.post(
  '/:id/live',
  zValidator('param', idParamSchema),
  DEVICE_OWN,
  zValidator(
    'json',
    agentSessionLiveBatchSchema,
    invalid(
      'invalid live batch: { items: [1..200] }, each item one of message, messageEnd, text, thinking, status, retry, compacted, rateLimit, context, ended, suggestion (@forge/contracts/agent-session-live)',
    ),
  ),
  async (c) => {
    const { id } = c.req.valid('param');
    const { items } = c.req.valid('json');
    if (!c.get('deviceId'))
      throw forbidden('only the device running this session may post what it produces');
    const session = await loadSessionOr404(id);
    assertDeviceOwnsSession(c, session);
    if (items.some((item) => item.kind === 'compacted')) {
      await markReceiverCompacted(session.id, CONVERSATION_AGENT_MARKER, new Date().toISOString());
    }
    broadcastLive(session, conversationOfSession(session.metadata), items);
    return c.json({ shown: items.length }, 202);
  },
);
