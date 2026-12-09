// The doors the case replaced (ISS-1536 phase 5, REQ-110): an ask of a master, a raise of an owed item
// to the owner and the in-flight read. A caller that still holds the old shape is refused by name,
// naming the case door that serves it now, never a bare "unknown action" or Not Found, and nothing is
// written. This is the whole of what is left of them: no handler behind it, no compatibility branch.

import type { Refusal } from '@forge/contracts/refusal';
import type { Hono } from 'hono';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { noQuery } from '../middleware/zod-validator.js';
import { requiresPublic } from '../permissions/index.js';

/** Where the case door takes each removed act, as the refusal says it. */
const REMOVED_ACTS: Readonly<Record<string, string>> = {
  ask_master:
    'a room agent asks its master in a case: support.case_say { title, body, thread, waitOn: { role: master } } opens it and support.case_say { case, body } says the next round; the master answers in the case, and the answer comes back to your support.case_wait or support.case_read (a master that hands you facts for a thread does it with master-tells)',
  raise_owed:
    'what waits on the owner is on his Needs-you list in Forge, and a case that needs his decision waits on his seat: support.case_say { case, body, waitOn: { role: owner }, options, recommendation }; ask him in the technical channel too, once for that wait, with support.ask_owner { thread, question, case }',
  in_flight:
    'read the case that holds the need with support.case_read, and the live state of the work with support.system',
};

/** The refusal each act the case door replaced is answered with, by act: the tool refuses a call of one by it. */
export const REMOVED_ACT_REFUSALS: Readonly<Record<string, Refusal>> = Object.fromEntries(
  Object.entries(REMOVED_ACTS).map(([action, door]) => [
    action,
    {
      code: 'SUPPORT_DOOR_REMOVED',
      path: '/action',
      detail: `support.${action} is removed: ${door}. Nothing was done.`,
    },
  ]),
);

const CASES =
  'the case door: a room agent says in a case with support.case_say / case_read / case_wait; a master, the owner and the orchestrator read and say through forge_cases or `GET /api/projects/:id/cases`, `POST /api/cases/:caseId/messages`';

const answer = (what: string) => (c: Parameters<typeof refused>[0]) =>
  refused(
    c,
    [
      {
        code: 'SUPPORT_DOOR_REMOVED',
        path: '',
        detail: `${what} is removed: ${CASES}. Nothing was written.`,
      },
    ],
    'SUPPORT_DOOR_REMOVED',
  );

const REMOVED_IS_PUBLIC = requiresPublic(
  'a removed door answers anyone the refusal naming the case door; it reads and writes nothing',
);

/** The routes of the removed doors: each answers its refusal and writes nothing. */
export function mountRemovedDoors(app: Hono<{ Variables: AuthVars }>): void {
  app.post(
    '/:id/support/session/master-asks',
    REMOVED_IS_PUBLIC,
    answer("a room agent's ask of its master"),
  );
  app.post(
    '/:id/support/session/owed-raises',
    REMOVED_IS_PUBLIC,
    answer("a room agent's raise of an owed item to the owner"),
  );
  app.post('/:id/support/session/in-flight', REMOVED_IS_PUBLIC, answer('the in-flight read'));
  app.get(
    '/:id/support/master-asks',
    REMOVED_IS_PUBLIC,
    noQuery,
    answer("the list of a master's asks"),
  );
  app.post(
    '/:id/support/master-asks/:askId/answer',
    REMOVED_IS_PUBLIC,
    answer("a master's answer to an ask"),
  );
  app.post(
    '/:id/support/master-asks/:askId/follow-up',
    REMOVED_IS_PUBLIC,
    answer("a master's follow-up on an answered ask"),
  );
}
