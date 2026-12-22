// A room agent's tree doors (ISS-2041, REQ-143): the room's own session places the messages it is handed,
// reserves an ask before it questions a person and records a decision, in the tree of the thread's
// conversation, the same rows and refusals the receiver's doors write. A session holds no role in the
// project, so the REST doors refuse its token; this act runs them as the room's principal and records
// nothing of its own. Every `TREE_*` refusal comes back by its own code.

import {
  placeRequestSchema,
  recordDecisionRequestSchema,
  reserveAskRequestSchema,
  sentAskRequestSchema,
  settleAskRequestSchema,
  type SupportTreeRequest,
  treeBranchQuerySchema,
  treePrecedentsQuerySchema,
} from '@forge/contracts/conversation-tree';
import type { z } from 'zod';
import { recordDecision, reserveAsk, settleAsk, markAskSent } from '../conversations/tree-ledgers.js';
import { readBranch, readPrecedents } from '../conversations/tree-read.js';
import { placeMessage } from '../conversations/tree-service.js';
import { channelOf, type TreeOutcome } from '../conversations/tree-shared.js';
import { db } from '../db/client.js';
import { no, knownThread, type Outcome, threadUnknown } from './outcome.js';
import { refusalOf } from './refusals.js';
import type { RoomRow } from './store.js';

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
      `the ${door} door takes another shape: ${issue?.message ?? 'invalid'}; its fields are in the capability card of POST /api/conversations/:id/tree/${door === 'decision' ? 'decisions' : door}`,
    ),
  };
}

export async function treeAct(room: RoomRow, input: TreeActInput): Promise<Outcome<unknown>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const by = room.principalUserId;
  const askId = (): string | null => input.askId ?? null;
  const needsAsk = () =>
    no<never>('SUPPORT_REFUSED', '/ask', `the ${input.door} door names the ask it is about: send \`ask\``);
  switch (input.door) {
    case 'place': {
      const r = judged(placeRequestSchema, input.payload, 'place');
      return r.ok ? answered(await placeMessage(by, conversationId, r.value)) : r.out;
    }
    case 'ask': {
      const r = judged(reserveAskRequestSchema, input.payload, 'asks');
      return r.ok ? answered(await reserveAsk(by, conversationId, r.value)) : r.out;
    }
    case 'sent': {
      const ask = askId();
      if (!ask) return needsAsk();
      const r = judged(sentAskRequestSchema, input.payload, 'sent');
      return r.ok ? answered(await markAskSent(conversationId, ask, r.value)) : r.out;
    }
    case 'settle': {
      const ask = askId();
      if (!ask) return needsAsk();
      const r = judged(settleAskRequestSchema, input.payload, 'settle');
      return r.ok ? answered(await settleAsk(conversationId, ask, r.value)) : r.out;
    }
    case 'decision': {
      const r = judged(recordDecisionRequestSchema, input.payload, 'decision');
      return r.ok ? answered(await recordDecision(by, conversationId, r.value)) : r.out;
    }
    case 'branch': {
      const r = judged(treeBranchQuerySchema, input.payload, 'branch');
      if (!r.ok) return r.out;
      const channel = await channelOf(db, conversationId);
      if (!channel) return threadUnknown(input.thread);
      const { message, node, archived } = r.value;
      const at = message !== undefined ? { message } : node !== undefined ? { node } : null;
      return at ? answered(await readBranch(channel, at, { archived })) : needsAsk();
    }
    case 'precedents': {
      const r = judged(treePrecedentsQuerySchema, input.payload, 'precedents');
      if (!r.ok) return r.out;
      const channel = await channelOf(db, conversationId);
      if (!channel) return threadUnknown(input.thread);
      return answered(await readPrecedents(channel, r.value));
    }
  }
}

