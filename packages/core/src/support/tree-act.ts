import {
  answerQuestionDoorSchema,
  recordDecisionRequestSchema,
  reserveAskRequestSchema,
  type SupportTreeRequest,
  sentAskRequestSchema,
  settleAskRequestSchema,
  supportPlaceRequestSchema,
  treeBranchQuerySchema,
  treePrecedentsQuerySchema,
} from '@forge/contracts/conversation-tree';
import { roomIncidentRecordSchema } from '@forge/contracts/room-incidents';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import {
  channelOf,
  markAskSent,
  placeMessage,
  readBranch,
  readPrecedents,
  recordDecision,
  reserveAsk,
  settleAsk,
  type TreeOutcome,
} from '../conversations/index.js';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { knownThread, no, type Outcome, threadUnknown } from './outcome.js';
import { answerHandedQuestion } from './question-task.js';
import { refusalOf } from './refusals.js';
import { recordIncident } from './room-incident-record.js';
import type { RoomRow } from './store.js';
import { withTranscriptIds } from './tree-message-ref.js';

/** The room is the receiver's own: a room incident names its signal and the chat messages it quotes (`room-incidents.ts`). */
const INCIDENT_REQUEST = roomIncidentRecordSchema.omit({ rid: true });

export type TreeActInput = { action: 'tree' } & SupportTreeRequest;

function answered<T>(outcome: TreeOutcome<T>): Outcome<T> {
  if (outcome.ok) return { ok: true, value: outcome.value };
  return {
    ok: false,
    refusals: outcome.refusals.map((r) =>
      refusalOf('SUPPORT_REFUSED', r.path, `${r.code}: ${r.detail}`),
    ),
  };
}

function judged<S extends z.ZodType>(
  schema: S,
  body: unknown,
  door: string,
): { ok: true; value: z.infer<S> } | { ok: false; out: Outcome<never> } {
  const parsed = schema.safeParse(body);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issue = parsed.error.issues[0];
  return {
    ok: false,
    out: no(
      'SUPPORT_REFUSED',
      `/body${issue?.path.length ? `/${issue.path.join('/')}` : ''}`,
      `the ${door} door takes another shape: ${issue?.message ?? 'invalid'}; its fields are in ${door === 'answer' ? 'the capability card of support.tree' : `the capability card of POST /api/conversations/:id/tree/${door === 'decision' ? 'decisions' : door}`}`,
    ),
  };
}

/** Record a person's message (a transcript id, or the chat's own) as the answer to an open Forge question. */
async function answerQuestion(
  room: RoomRow,
  thread: string,
  given: z.infer<typeof answerQuestionDoorSchema>,
): Promise<Outcome<{ recorded: true }>> {
  const [said] = await db
    .select({ externalId: conversationMessages.externalId })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, given.message))
    .limit(1);
  const { question, message, ...rest } = given;
  return answerHandedQuestion(room, {
    thread,
    forgeQuestion: question,
    message: said?.externalId ?? message,
    ...rest,
  });
}

export async function treeAct(room: RoomRow, input: TreeActInput): Promise<Outcome<unknown>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const by = room.principalUserId;
  const named = await withTranscriptIds(conversationId, input.payload);
  if (!named.ok) return named.out;
  const payload = named.payload;
  const askId = (): string | null => input.askId ?? null;
  const needsAsk = () =>
    no<never>(
      'SUPPORT_REFUSED',
      '/ask',
      `the ${input.door} door names the ask it is about: send \`ask\``,
    );
  switch (input.door) {
    case 'place': {
      const r = judged(supportPlaceRequestSchema, payload, 'place');
      if (!r.ok) return r.out;
      const { answers, ...request } = r.value;
      const placed = answered(await placeMessage(by, conversationId, request));
      if (!placed.ok || !answers) return placed;
      // the placement is the answer (ISS-2229): each question it names is settled by this message;
      // a refusal leaves the placement standing, and placing again reads it back and retries the rest
      const settled: string[] = [];
      for (const a of answers) {
        const out = await answerQuestion(room, input.thread, { ...a, message: request.message });
        if (!out.ok) return out;
        settled.push(a.question);
      }
      return { ok: true, value: { ...placed.value, answered: settled } };
    }
    case 'ask': {
      const r = judged(reserveAskRequestSchema, payload, 'asks');
      return r.ok ? answered(await reserveAsk(by, conversationId, r.value)) : r.out;
    }
    case 'sent': {
      const ask = askId();
      if (!ask) return needsAsk();
      const r = judged(sentAskRequestSchema, payload, 'sent');
      return r.ok ? answered(await markAskSent(conversationId, ask, r.value)) : r.out;
    }
    case 'settle': {
      const ask = askId();
      if (!ask) return needsAsk();
      const r = judged(settleAskRequestSchema, payload, 'settle');
      return r.ok ? answered(await settleAsk(conversationId, ask, r.value)) : r.out;
    }
    case 'decision': {
      const r = judged(recordDecisionRequestSchema, payload, 'decision');
      return r.ok ? answered(await recordDecision(by, conversationId, r.value)) : r.out;
    }
    case 'branch': {
      const r = judged(treeBranchQuerySchema, payload, 'branch');
      if (!r.ok) return r.out;
      const channel = await channelOf(db, conversationId);
      if (!channel) return threadUnknown(input.thread);
      const { message, node, archived } = r.value;
      const at = message !== undefined ? { message } : node !== undefined ? { node } : null;
      return at ? answered(await readBranch(channel, at, { archived })) : needsAsk();
    }
    case 'incident': {
      const r = judged(INCIDENT_REQUEST, payload, 'incident');
      if (!r.ok) return r.out;
      const out = await recordIncident(room.projectId, { rid: room.rid, ...r.value });
      return out.ok
        ? out
        : {
            ok: false,
            refusals: out.refusals.map((x) =>
              refusalOf('SUPPORT_REFUSED', x.path, `${x.code}: ${x.detail}`),
            ),
          };
    }
    case 'answer': {
      const r = judged(answerQuestionDoorSchema, payload, 'answer');
      if (!r.ok) return r.out;
      return answerQuestion(room, input.thread, r.value);
    }
    case 'precedents': {
      const r = judged(treePrecedentsQuerySchema, payload, 'precedents');
      if (!r.ok) return r.out;
      const channel = await channelOf(db, conversationId);
      if (!channel) return threadUnknown(input.thread);
      return answered(await readPrecedents(channel, r.value));
    }
  }
}
