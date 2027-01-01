import {
  ROOM_INCIDENT_RECORD_SHAPE,
  ROOM_INCIDENT_SETTLE_SHAPE,
  ROOM_INCIDENT_STOP_SHAPE,
  ROOM_INCIDENT_WORD_SHAPE,
  roomIncidentRecordSchema,
  roomIncidentReplaySchema,
  roomIncidentSettleSchema,
  roomIncidentStopSchema,
  roomIncidentWordSchema,
} from '@forge/contracts/room-incidents';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { recordIncident } from './room-incident-record.js';
import { replayRoom } from './room-incident-replay.js';
import { recordSettle } from './room-incident-settle.js';
import { recordStop } from './room-incident-stop.js';
import { incidentView } from './room-incident-store.js';
import { incidentsReadBy, recordWord } from './room-incident-word.js';

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);
const incidentParam = zValidator(
  'param',
  z.object({ id: z.uuid(), incident: z.uuid() }),
  invalid('invalid path: the project id and the incident id are uuids'),
);

export function mountRoomIncidentRoutes(app: Hono<{ Variables: AuthVars }>): void {
  app.get(
    '/:id/support/room-incidents',
    projectParam,
    requiresOnParam('project.read', 'id'),
    noQuery,
    async (c) =>
      c.json({ incidents: (await incidentsReadBy(c.req.valid('param').id)).map(incidentView) }),
  );

  app.post(
    '/:id/support/room-incidents',
    projectParam,
    requiresOnParam('project.write', 'id'),
    strictBody(roomIncidentRecordSchema, ROOM_INCIDENT_RECORD_SHAPE),
    async (c) => {
      const out = await recordIncident(c.req.valid('param').id, c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'ROOM_INCIDENT_MESSAGE_WRONG_WRITER');
      return c.json(out.value, 201);
    },
  );

  app.get(
    '/:id/support/room-incidents/replay',
    projectParam,
    requiresOnParam('project.read', 'id'),
    zValidator(
      'query',
      roomIncidentReplaySchema,
      invalid('invalid query: rid, from and to, the last two as times with their offset'),
    ),
    async (c) => {
      const { rid, from, to } = c.req.valid('query');
      const out = await replayRoom(c.req.valid('param').id, {
        rid,
        from: new Date(from),
        to: new Date(to),
      });
      if (!out.ok) return refused(c, out.refusals, 'ROOM_INCIDENT_REPLAY_WINDOW');
      return c.json(out.value);
    },
  );

  app.post(
    '/:id/support/room-incidents/:incident/stop',
    incidentParam,
    requiresOnParam('project.write', 'id'),
    strictBody(roomIncidentStopSchema, ROOM_INCIDENT_STOP_SHAPE),
    async (c) => {
      const { id, incident } = c.req.valid('param');
      const out = await recordStop(id, incident, c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'ROOM_INCIDENT_WORD_NOT_OWNERS');
      return c.json(out.value, 201);
    },
  );

  app.post(
    '/:id/support/room-incidents/:incident/settle',
    incidentParam,
    requiresOnParam('project.write', 'id'),
    strictBody(roomIncidentSettleSchema, ROOM_INCIDENT_SETTLE_SHAPE),
    async (c) => {
      const { id, incident } = c.req.valid('param');
      const out = await recordSettle(
        id,
        incident,
        { userId: c.get('userId') },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'ROOM_INCIDENT_SETTLED');
      return c.json(out.value);
    },
  );

  app.post(
    '/:id/support/room-incidents/:incident/word',
    incidentParam,
    requiresOnParam('project.write', 'id'),
    strictBody(roomIncidentWordSchema, ROOM_INCIDENT_WORD_SHAPE),
    async (c) => {
      const { id, incident } = c.req.valid('param');
      const out = await recordWord(
        id,
        incident,
        { userId: c.get('userId'), agent: c.get('agency') === 'agent' },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'ROOM_INCIDENT_WORD_NOT_OWNERS');
      return c.json(out.value);
    },
  );
}
