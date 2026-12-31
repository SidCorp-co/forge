// ISS-2282 c49 (FB-1723): a post that put an open question without naming it in `asks`, made before the question
// was filed included, is recorded as its ask after the fact, the same fact `asks` stores at post time.

import { supportMasterPostAsksRequestSchema } from '@forge/contracts/support-channel';
import { and, asc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { askableQuestion, QUESTION_ASKED_TOOL } from '../questions/index.js';
import { no, type Outcome } from './outcome.js';
import { insertAction } from './store.js';
import { MASTER_POST } from './thread-answer.js';

const NOTHING = 'Nothing was recorded.';

export interface AskingPost {
  roomId: string;
  thread: string;
  conversationId: string | null;
  createdAt: Date;
}

export async function recordQuestionAskedBy(
  projectId: string,
  questionId: string,
  messageId: string,
  post: AskingPost,
  /** Who it was put to, and the room a direct message went in where it is not `post.roomId`'s. */
  put: { to?: string; rid?: string } = {},
): Promise<{ at: Date } | null> {
  const externalId = `question-asked:${questionId}:${messageId}`;
  const [held] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(eq(supportActions.externalId, externalId), eq(supportActions.tool, QUESTION_ASKED_TOOL)),
    )
    .limit(1);
  if (held) return null;
  const row = await insertAction({
    roomId: post.roomId,
    projectId,
    conversationId: post.conversationId,
    thread: post.thread,
    kind: 'routed',
    actorKind: 'core',
    tool: QUESTION_ASKED_TOOL,
    input: { of: questionId, ...put },
    output: { messageId },
    externalId,
    createdAt: post.createdAt,
  });
  return row ? { at: row.createdAt } : null;
}

export async function recordQuestionAsked(
  projectId: string,
  questionId: string,
  messageId: string,
): Promise<void> {
  const [post] = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      conversationId: supportActions.conversationId,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .where(and(eq(supportActions.externalId, messageId), eq(supportActions.tool, MASTER_POST)))
    .limit(1);
  if (post) await recordQuestionAskedBy(projectId, questionId, messageId, post);
}

export interface PostAsked {
  question: string;
  messageId: string;
  rid: string;
  thread: string;
  at: string;
  already: boolean;
}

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
  const post = records.find((r) => r.tool === MASTER_POST);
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
