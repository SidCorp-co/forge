// Doors over ONE port: the body is refused by name and the outcome passes through unchanged.

import {
  archiveRequestSchema,
  placeRequestSchema,
  recordDecisionRequestSchema,
  reserveAskRequestSchema,
  sentAskRequestSchema,
  settleAskRequestSchema,
  treeBranchQuerySchema,
  treeNodesQuerySchema,
  treePrecedentsQuerySchema,
} from '@forge/contracts/conversation-tree';
import { z } from 'zod';
import { analyseMessage } from './analyse.js';
import type { TreeCall, TreeOutcome, TreePort } from './port.js';


export const TREE_TOOL_DOORS = [
  'analyse',
  'place',
  'ask',
  'sent',
  'settle',
  'decision',
  'branch',
  'precedents',
  'nodes',
  'asks',
  'decisions',
  'unplaced',
  'archive',
] as const;
export type TreeToolDoor = (typeof TREE_TOOL_DOORS)[number];

export interface TreeToolInput {
  door: TreeToolDoor;
  askId?: string | undefined;
  node?: string | undefined;
  payload?: unknown;
}

const analyseSchema = z.strictObject({ message: z.uuid() });

const refusedShape = <T>(door: string, body: unknown, schema: z.ZodType<T>):
  | { ok: true; value: T }
  | { ok: false; out: TreeOutcome<never> } => {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return { ok: true, value: parsed.data };
  const issue = parsed.error.issues[0];
  return {
    ok: false,
    out: {
      ok: false,
      refusals: [
        {
          code: 'SUPPORT_REFUSED' as never,
          path: `/body${issue?.path.length ? `/${issue.path.join('/')}` : ''}`,
          detail: `the ${door} door takes another shape: ${issue?.message ?? 'invalid'}`,
        },
      ],
    },
  };
};

const needs = (what: 'ask' | 'node', door: string): TreeOutcome<never> => ({
  ok: false,
  refusals: [
    {
      code: 'SUPPORT_REFUSED' as never,
      path: `/${what}`,
      detail: `the ${door} door names the ${what === 'ask' ? 'ask it is about: send `askId`' : 'point it is about: send `node`'}`,
    },
  ],
});

export function createToolset(port: TreePort) {
  return {
    port,
    async call(call: TreeCall, input: TreeToolInput): Promise<TreeOutcome<unknown>> {
      const { door, payload } = input;
      switch (door) {
        case 'analyse': {
          const r = refusedShape(door, payload, analyseSchema);
          return r.ok ? analyseMessage(port, call, r.value) : r.out;
        }
        case 'place': {
          const r = refusedShape(door, payload, placeRequestSchema);
          return r.ok ? port.place(call, r.value) : r.out;
        }
        case 'ask': {
          const r = refusedShape(door, payload, reserveAskRequestSchema);
          return r.ok ? port.reserveAsk(call, r.value) : r.out;
        }
        case 'sent': {
          if (!input.askId) return needs('ask', door);
          const r = refusedShape(door, payload, sentAskRequestSchema);
          return r.ok ? port.markAskSent(call, input.askId, r.value) : r.out;
        }
        case 'settle': {
          if (!input.askId) return needs('ask', door);
          const r = refusedShape(door, payload, settleAskRequestSchema);
          return r.ok ? port.settleAsk(call, input.askId, r.value) : r.out;
        }
        case 'decision': {
          const r = refusedShape(door, payload, recordDecisionRequestSchema);
          return r.ok ? port.recordDecision(call, r.value) : r.out;
        }
        case 'branch': {
          const r = refusedShape(door, payload, treeBranchQuerySchema);
          if (!r.ok) return r.out;
          const { message, node, archived } = r.value;
          const by = message !== undefined ? { message } : { node: node as string };
          return port.readBranch(call, by, { archived });
        }
        case 'precedents': {
          const r = refusedShape(door, payload, treePrecedentsQuerySchema);
          return r.ok ? port.readPrecedents(call, r.value) : r.out;
        }
        case 'nodes': {
          const r = refusedShape(door, payload, treeNodesQuerySchema);
          if (!r.ok) return r.out;
          const { state, archived, across, after } = r.value;
          const states = state === undefined ? undefined : Array.isArray(state) ? state : [state];
          return port.readNodes(call, { states, archived, across, after });
        }
        case 'asks':
          return port.readOpenAsks(call);
        case 'decisions':
          return port.readDecisions(call);
        case 'unplaced':
          return port.readUnplaced(call);
        case 'archive': {
          if (!input.node) return needs('node', door);
          const r = refusedShape(door, payload, archiveRequestSchema);
          return r.ok ? port.markArchive(call, input.node, r.value) : r.out;
        }
      }
    },
  };
}
