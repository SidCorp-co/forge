// A room's actions as the project reads them (REQ-75 BC-18): the newest inside an optional window,
// oldest first, and whether the limit cut it (ISS-1215). The daily review reads its day by the window.

import { SUPPORT_ACTION_KINDS } from '@forge/contracts/support';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { projectHoldsRoom, supportActionsOf } from './read.js';
import { readRoomDay } from './room-day.js';
import { readRoomKindMetrics } from './room-kind-read.js';
import { roomById } from './store.js';

const roomParam = zValidator(
  'param',
  z.object({ id: z.uuid(), roomId: z.uuid() }),
  invalid(
    'invalid path: a project uuid and a support room uuid (its `id` in GET /api/projects/:id/support/rooms, never its `rid`)',
  ),
);

// `since` inclusive, `until` exclusive, each an ISO timestamp with its offset; one before the other.
const WINDOW = {
  since: z.iso.datetime({ offset: true }).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
};
const inOrder = (q: { since?: string | undefined; until?: string | undefined }) =>
  !q.since || !q.until || Date.parse(q.since) < Date.parse(q.until);
const ORDER = { path: ['until'], message: '`until` must come after `since`' };
const actionsWindow = z.strictObject(WINDOW).refine(inOrder, ORDER);

const actionsFilter = z
  .strictObject({
    ...WINDOW,
    kind: z.enum(SUPPORT_ACTION_KINDS).optional(),
    tool: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{1,100}$/, 'a tool name such as message_unhandled')
      .optional(),
    errorCode: z
      .string()
      .regex(/^[A-Za-z0-9_]{1,80}$/, 'a refusal code such as 40P01 or HANDLE_HAS_NO_NAME')
      .optional(),
  })
  .refine(inOrder, ORDER);

export function mountActionsRoute(routes: Hono<{ Variables: AuthVars }>): void {
  mountRoomKindRoute(routes);
  routes.get(
    '/:id/support/rooms/:roomId/actions',
    roomParam,
    requiresOnParam('project.read', 'id'),
    zValidator(
      'query',
      actionsFilter,
      invalid(
        'invalid query: { since?: ISO timestamp with offset, until?: one after since, kind?: an action kind, tool?: a tool name, errorCode?: a refusal code }',
      ),
    ),
    async (c) => {
      const { id, roomId } = c.req.valid('param');
      const q = c.req.valid('query');
      const read = await supportActionsOf(c.get('userId'), id, roomId, {
        since: q.since ? new Date(q.since) : undefined,
        until: q.until ? new Date(q.until) : undefined,
        kind: q.kind,
        tool: q.tool,
        code: q.errorCode,
      });
      if (!read) {
        return refused(
          c,
          [
            {
              code: 'SUPPORT_ROOM_UNKNOWN',
              path: '/roomId',
              detail: `this project holds no support room ${roomId}`,
            },
          ],
          'SUPPORT_REFUSED',
        );
      }
      return c.json(read);
    },
  );

  // the room's daily line (ISS-1356): corrections and re-asks per turn, screen claims and their looks,
  // and each owner message left 30 minutes or more unanswered; the day before `until` by default
  routes.get(
    '/:id/support/rooms/:roomId/day',
    roomParam,
    requiresOnParam('project.read', 'id'),
    zValidator(
      'query',
      actionsWindow,
      invalid('invalid query: { since?: ISO timestamp with offset, until?: one after since }'),
    ),
    async (c) => {
      const { id, roomId } = c.req.valid('param');
      const q = c.req.valid('query');
      const room = await roomById(roomId);
      if (!room || !(await projectHoldsRoom(id, room))) {
        return refused(
          c,
          [
            {
              code: 'SUPPORT_ROOM_UNKNOWN',
              path: '/roomId',
              detail: `this project holds no support room ${roomId}`,
            },
          ],
          'SUPPORT_REFUSED',
        );
      }
      const until = q.until ? new Date(q.until) : new Date();
      const since = q.since ? new Date(q.since) : new Date(until.getTime() - DAY_MS);
      return c.json(await readRoomDay(room, since, until));
    },
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

function mountRoomKindRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/room-kinds',
    zValidator(
      'param',
      z.object({ id: z.uuid() }),
      invalid('invalid path: the project id is a uuid'),
    ),
    requiresOnParam('project.read', 'id'),
    zValidator(
      'query',
      actionsWindow,
      invalid('invalid query: { since?: ISO timestamp with offset, until?: one after since }'),
    ),
    async (c) => {
      const q = c.req.valid('query');
      return c.json(
        await readRoomKindMetrics(c.req.valid('param').id, {
          ...(q.since ? { since: new Date(q.since) } : {}),
          ...(q.until ? { until: new Date(q.until) } : {}),
        }),
      );
    },
  );
}
