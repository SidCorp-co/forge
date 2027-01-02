// The one rule every master door of a room is held to (ISS-2095): `/:id/support/master-*` and the
// master's context read are the project's placed master's. An agent's token from anywhere else is
// refused by name; a person's, or their chat session's acting as them, is left to the door's own permission.

import type { MiddlewareHandler } from 'hono';
import { currentPatScope } from '../credentials/pat-scope.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { no } from './outcome.js';
import { runThreadRead } from './run-thread-read.js';

const MASTER_DOOR = /^\/api\/projects\/([^/]+)\/support\/(master-|context$)/;
// a promise's record is a read any project reader already has in its room's actions, so a judge may read it too (ISS-2288 c26)
const LEDGER_READ = /^\/api\/projects\/[^/]+\/support\/master-promises(\/[^/]+)?$/;

export function masterDoorsSeat(): MiddlewareHandler<{ Variables: AuthVars }> {
  return async (c, next) => {
    const door = MASTER_DOOR.exec(c.req.path);
    const read = c.req.method === 'GET' && LEDGER_READ.test(c.req.path);
    if (door && !read && c.get('agency') === 'agent') {
      const seat = currentPatScope()?.seat;
      const admitted =
        seat?.kind === 'person' || (seat?.kind === 'master' && seat.projectId === door[1]);
      const byRun = admitted ? false : await runThreadRead(c, door[1] as string);
      if (!admitted && byRun !== true) {
        const out = no(
          'SUPPORT_MASTER_SEAT_REQUIRED',
          '',
          `this door is the placed master's of project ${door[1]}, and this is ${seat?.what ?? 'a token no seat was read for'}${seat?.kind === 'master' ? ` of project ${seat.projectId}` : ''}. Only the project's live master session, calling with its checkout's credential and naming no run or job, may act here. Return the act to the master that dispatched you: it makes the call from its own pane. Nothing was done.${typeof byRun === 'string' ? ` A run does read a thread its leased issue links: ${byRun}` : ''}`,
        );
        if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      }
    }
    await next();
  };
}
