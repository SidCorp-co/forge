// The route of the master's thread read (`master-thread-read.ts`): the newest posts, those before a time, or from a message on.

import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import {
  CHAT_ID,
  POSTS_MAX,
  POSTS_SHOWN,
  readThreadAsMaster,
  threadParam,
} from './master-thread-read.js';

const threadQuery = zValidator(
  'query',
  z
    .strictObject({
      rid: CHAT_ID.optional(),
      n: z.coerce.number().int().min(1).max(POSTS_MAX).optional(),
      before: z.iso.datetime({ offset: true }).optional(),
      message: CHAT_ID.optional(),
    })
    .refine((q) => !(q.before && q.message), {
      message: 'name `before` or `message`, never both',
    }),
  invalid(
    `invalid query: { rid?: the room the thread is in, n?: how many posts (1..${POSTS_MAX}, default ${POSTS_SHOWN}), before?: an ISO time, the posts before it (the \`earlier\` call names it), message?: a chat message id, the posts from it on; before and message never both }`,
  ),
);

/** `GET /:id/support/master-posts/threads/:thread`: the thread's recent posts, read before a post. */
export function mountMasterThreadRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/master-posts/threads/:thread',
    threadParam,
    requiresOnParam('project.write', 'id'),
    threadQuery,
    async (c) => {
      const { id, thread } = c.req.valid('param');
      const q = c.req.valid('query');
      const out = await readThreadAsMaster(
        { userId: c.get('userId'), projectId: id },
        {
          thread,
          rid: q.rid,
          n: q.n,
          before: q.before ? new Date(q.before) : undefined,
          message: q.message,
        },
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}
