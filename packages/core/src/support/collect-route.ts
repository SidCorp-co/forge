import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { type CollectRead, collectWindow, collectWindowRefusal, readCollect } from './collect.js';
import { no, type Outcome } from './outcome.js';
import { roomsOfProject } from './store.js';

const param = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);
const iso = z.iso.datetime();
const windowShape = {
  since: iso,
  until: iso.optional(),
  room: z.uuid().optional(),
};
const collectBody = z.object(windowShape).strict();
const collectQuery = zValidator(
  'query',
  z.object(windowShape),
  invalid('invalid query: since (and until) are ISO times; room is a support room uuid'),
);

const ADMIN = requiresOnParam('project.admin', 'id');
const READ = requiresOnParam('project.read', 'id');

type Per = { room: string; rid: string } & CollectRead & { offered?: number };

async function run(
  projectId: string,
  req: { since: string; until?: string | undefined; room?: string | undefined },
  act: boolean,
): Promise<Outcome<{ rooms: Per[] }>> {
  const window = {
    since: new Date(req.since),
    until: req.until ? new Date(req.until) : new Date(),
  };
  const bad = collectWindowRefusal(window);
  if (bad) return no('SUPPORT_REFUSED', '/since', bad);
  const held = await roomsOfProject(projectId);
  const rooms = req.room ? held.filter((r) => r.id === req.room) : held;
  if (req.room && rooms.length === 0) {
    return no(
      'SUPPORT_ROOM_UNKNOWN',
      '/room',
      `${req.room} is no room of this project: its rooms are ${held.map((r) => r.id).join(', ') || 'none'}`,
    );
  }
  const out: Per[] = [];
  for (const room of rooms) {
    const read = act ? await collectWindow(room, window) : await readCollect(room, window);
    out.push({ room: room.id, rid: room.rid, ...read });
  }
  return { ok: true, value: { rooms: out } };
}

export function mountCollectRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get('/:id/support/collect', param, READ, collectQuery, async (c) => {
    const out = await run(c.req.valid('param').id, c.req.valid('query'), false);
    if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
    return c.json({ collect: out.value });
  });
  routes.post(
    '/:id/support/collect',
    param,
    ADMIN,
    strictBody(collectBody, '{ since, until?, room? }: ISO times; room is a support room uuid'),
    async (c) => {
      const out = await run(c.req.valid('param').id, c.req.valid('json'), true);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ collect: out.value });
    },
  );
}
