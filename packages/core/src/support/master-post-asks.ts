// A master records that an earlier post of its own already put an open question to its person (ISS-2282
// criterion 49, FB-1720, FB-1723): `asks` on a post records the ask only at post time, so a post that named
// nothing, or one made before the question was filed, left the question listed as never asked, and the
// brief's only ways out were asking again or voiding it. `POST /:id/support/master-posts/:messageId/asks`
// stores the same fact a post naming the question in `asks` stores (`recordQuestionAskedBy`), at the post's
// own time and thread, and the brief then lists the question once, as asked. Refused by name, recording
// nothing: a message that is no master post, another project's master post, a question of another project,
// and a question no longer open.

import { supportMasterPostAsksRequestSchema } from '@forge/contracts/support-channel';
import { asc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { askableQuestion } from '../questions/index.js';
import { TOOL } from './master-post.js';
import { recordQuestionAskedBy } from './master-voice-asked.js';
import { no, type Outcome } from './outcome.js';

const NOTHING = 'Nothing was recorded.';

export interface PostAsked {
  question: string;
  messageId: string;
  rid: string;
  thread: string;
  /** When the post put it: the time the question now reads as asked. */
  at: string;
  /** True where this ask was already on record; nothing new was written. */
  already: boolean;
}

/** Records master post `messageId` of project `projectId` as the ask of its open question `asks`. */
export async function recordPostAsked(
  projectId: string,
  messageId: string,
  asks: string,
): Promise<Outcome<PostAsked>> {
  const records = await db
    .select({
      kind: supportActions.kind,
      tool: supportActions.tool,
      projectId: supportActions.projectId,
      input: supportActions.input,
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      conversationId: supportActions.conversationId,
      createdAt: supportActions.createdAt,
      rid: supportRooms.rid,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(eq(supportActions.externalId, messageId))
    .orderBy(asc(supportActions.createdAt));
  const post = records.find((r) => r.tool === TOOL);
  if (!post) {
    return no(
      'SUPPORT_POST_UNKNOWN',
      '/messageId',
      `message ${messageId} is no post this project's master made through master-posts${records.length > 0 ? ` (the record holds it as a ${records[0]?.kind})` : ''}: name the \`messageId\` the asking post's answer carried; a question put by a member's or a bot's message is not your ask. ${NOTHING}`,
    );
  }
  const madeFor = (post.input as { for?: unknown } | null)?.for;
  if ((typeof madeFor === 'string' ? madeFor : post.projectId) !== projectId) {
    return no(
      'SUPPORT_POST_NOT_YOURS',
      '/messageId',
      `message ${messageId} is another project's master post: only a post made for this project records this project's ask. ${NOTHING}`,
    );
  }
  const question = await askableQuestion(projectId, asks);
  if (question === 'other_project') {
    return no(
      'SUPPORT_ASKS_OTHER_PROJECT',
      '/asks',
      `${asks} is another project's question: a post records the ask only of an open question of its own project. ${NOTHING}`,
    );
  }
  if (question !== 'open') {
    return no(
      'SUPPORT_ASKS_UNKNOWN',
      '/asks',
      question === 'not_open'
        ? `${asks} is a question no longer open: an answered or voided question takes no ask. ${NOTHING}`
        : `${asks} is no question of this project: name the id the brief's open-questions line listed. ${NOTHING}`,
    );
  }
  const written = await recordQuestionAskedBy(projectId, asks, messageId, post);
  return {
    ok: true,
    value: {
      question: asks,
      messageId,
      rid: post.rid,
      thread: post.thread,
      at: (written?.at ?? post.createdAt).toISOString(),
      already: written === null,
    },
  };
}

const postParam = zValidator(
  'param',
  z.object({
    id: z.uuid(),
    messageId: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_-]+$/),
  }),
  invalid('invalid path: a project uuid and the chat message id a master post answered'),
);

/** `POST /:id/support/master-posts/:messageId/asks`: an earlier post of this project's master recorded as an open question's ask. */
export function mountMasterPostAsksRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.post(
    '/:id/support/master-posts/:messageId/asks',
    postParam,
    requiresOnParam('project.write', 'id'),
    strictBody(supportMasterPostAsksRequestSchema, '{ asks }: the open question that post put'),
    async (c) => {
      const { id, messageId } = c.req.valid('param');
      const out = await recordPostAsked(id, messageId, c.req.valid('json').asks);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, out.value.already ? 200 : 201);
    },
  );
}
