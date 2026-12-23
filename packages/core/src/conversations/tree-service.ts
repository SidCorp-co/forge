// The placement ledger's write (ISS-2039, REQ-143 BC-2, BC-3): `place` puts an inbound message in its
// room's tree as the agent's own wording, with the message's transcript id and none of its text. One
// call is one message at one revision and up to five acts; the whole call commits or none of it does,
// under the room's lock, and the same (room, message, revision) sent again answers the nodes it made
// and writes nothing. Which act a message is, and which point it joins, is the caller's analysis:
// nothing here routes. Refusals name what was wrong and where, and leave the tree as it was.

import type {
  PlaceRequest,
  PlaceView,
  TreeNodeView,
  TreePlaceActRequest,
} from '@forge/contracts/conversation-tree';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  conversationDecisions,
  conversationNodes,
  conversationPlacements,
} from '../db/schema-conversation-tree.js';
import { lockXact } from '../lib/advisory-lock.js';
import type { Executor } from './db-executor.js';
import { SUBJECT_FIELDS } from './receiver-reads.js';
import { fieldsRefusal, fingerprintOf, statementCopiesRefusal } from './tree-rules.js';
import {
  abort,
  abortedRefusals,
  type Channel,
  channelOf,
  messageOf,
  nodeView,
  projectOf,
  refuse,
  type TreeOutcome,
  treeAbort,
} from './tree-shared.js';

type NodeRow = typeof conversationNodes.$inferSelect;

async function nodeIn(
  tx: Executor,
  channel: Channel,
  nodeId: string,
  path: string,
): Promise<NodeRow> {
  const [row] = await tx
    .select()
    .from(conversationNodes)
    .where(
      and(
        eq(conversationNodes.id, nodeId),
        inArray(conversationNodes.conversationId, [channel.id, ...channel.siblings]),
      ),
    )
    .limit(1);
  if (!row) {
    return abort(
      'TREE_NODE_UNKNOWN',
      path,
      `node ${nodeId} is no point of this room's tree or of another thread of its chat room: read the points with GET /api/conversations/${channel.id}/tree/nodes (?across=room lists the other threads') and send one of those ids`,
    );
  }
  return row;
}

/** The refusal naming the decision a decided point stands on, who made it and when. */
async function holdsDecision(
  tx: Executor,
  node: NodeRow,
  path: string,
  what: string,
): Promise<void> {
  if (node.state !== 'decided') return;
  const [d] = await tx
    .select()
    .from(conversationDecisions)
    .where(
      and(eq(conversationDecisions.nodeId, node.id), eq(conversationDecisions.state, 'effective')),
    )
    .limit(1);
  abort(
    'TREE_DECISION_HOLDS',
    path,
    d
      ? `node ${node.id} stands on decision ${d.id}, made by ${d.decidedByLabel ?? d.decidedByKey} at ${d.createdAt.toISOString()}; ${what} would contradict it. A later message does not replace a decision: only a new decision of ${d.decidedByLabel ?? d.decidedByKey} or a project administrator does, with POST /api/conversations/${node.conversationId}/tree/decisions on the same subject`
      : `node ${node.id} is decided; ${what} is refused`,
  );
}

function assertOpen(node: NodeRow, path: string, what: string): void {
  if (node.state === 'closed' || node.state === 'dropped') {
    abort(
      'TREE_NODE_CLOSED',
      path,
      `node ${node.id} is ${node.state} (${node.closedAt?.toISOString() ?? 'earlier'}): ${what} is refused. Open a new point, or attach this message as a detail of the closed one`,
    );
  }
}

/** Walk up from `from`: whether `target` is `from` or one of its ancestors. */
async function isAncestorOrSelf(tx: Executor, target: string, from: string): Promise<boolean> {
  const rows = await tx.execute<{ id: string }>(sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id FROM conversation_nodes WHERE id = ${from}
      UNION
      SELECT n.id, n.parent_id FROM conversation_nodes n JOIN up ON n.id = up.parent_id
    )
    SELECT id FROM up WHERE id = ${target} LIMIT 1
  `);
  return rows.length > 0;
}

async function applyAct(
  tx: Executor,
  channel: Channel,
  message: { id: string; content: string },
  act: TreePlaceActRequest,
  at: string,
): Promise<NodeRow> {
  const now = new Date();
  const refusals = (...r: (ReturnType<typeof statementCopiesRefusal> | null)[]) => {
    const found = r.filter((x): x is NonNullable<typeof x> => x !== null);
    if (found.length > 0) throw treeAbort(found);
  };
  switch (act.act) {
    case 'open': {
      refusals(
        statementCopiesRefusal(act.statement, message.content, `${at}/statement`),
        fieldsRefusal(act.fields, message.content, `${at}/fields`),
      );
      let project: string | null = null;
      if (act.project) {
        const p = projectOf(channel, act.project, `${at}/project`);
        if ('refusal' in p) throw treeAbort([p.refusal]);
        project = p.project;
      } else if (channel.scope.length === 1) {
        project = channel.scope[0] ?? null;
      }
      const [row] = await tx
        .insert(conversationNodes)
        .values({
          conversationId: channel.id,
          projectId: project,
          kind: act.kind,
          statement: act.statement,
          fields: act.fields ?? {},
          visibility: channel.visibility,
          bornMessageId: message.id,
        })
        .returning();
      if (!row) throw new Error('conversations: opening a point returned no row');
      return row;
    }
    case 'attach': {
      refusals(
        statementCopiesRefusal(act.statement, message.content, `${at}/statement`),
        fieldsRefusal(act.fields, message.content, `${at}/fields`),
      );
      const parent = await nodeIn(tx, channel, act.node, `${at}/node`);
      const [row] = await tx
        .insert(conversationNodes)
        .values({
          conversationId: channel.id,
          projectId: parent.projectId,
          kind: act.kind,
          statement: act.statement,
          fields: act.fields ?? {},
          parentId: parent.id,
          visibility: channel.visibility,
          bornMessageId: message.id,
        })
        .returning();
      if (!row) throw new Error('conversations: attaching a detail returned no row');
      await tx
        .update(conversationNodes)
        .set({ lastTouchedAt: now })
        .where(eq(conversationNodes.id, parent.id));
      return row;
    }
    case 'update': {
      refusals(
        act.statement === undefined
          ? null
          : statementCopiesRefusal(act.statement, message.content, `${at}/statement`),
        fieldsRefusal(act.fields, message.content, `${at}/fields`),
      );
      const node = await nodeIn(tx, channel, act.node, `${at}/node`);
      assertOpen(node, `${at}/node`, 'an update');
      await holdsDecision(tx, node, `${at}/node`, 'an update');
      const [row] = await tx
        .update(conversationNodes)
        .set({
          ...(act.kind ? { kind: act.kind } : {}),
          ...(act.statement ? { statement: act.statement } : {}),
          ...(act.fields ? { fields: { ...node.fields, ...act.fields } } : {}),
          lastTouchedAt: now,
        })
        .where(eq(conversationNodes.id, node.id))
        .returning();
      if (!row) throw new Error('conversations: updating a point returned no row');
      return row;
    }
    case 'close': {
      const node = await nodeIn(tx, channel, act.node, `${at}/node`);
      assertOpen(node, `${at}/node`, 'closing it again');
      await holdsDecision(tx, node, `${at}/node`, 'closing it');
      const [row] = await tx
        .update(conversationNodes)
        .set({ state: act.state, closedAt: now, lastTouchedAt: now })
        .where(eq(conversationNodes.id, node.id))
        .returning();
      if (!row) throw new Error('conversations: closing a point returned no row');
      return row;
    }
    case 'reparent': {
      const node = await nodeIn(tx, channel, act.node, `${at}/node`);
      if (act.parent !== null) {
        const parent = await nodeIn(tx, channel, act.parent, `${at}/parent`);
        if (await isAncestorOrSelf(tx, node.id, parent.id)) {
          abort(
            'TREE_PARENT_CYCLE',
            `${at}/parent`,
            `node ${parent.id} is node ${node.id} or sits beneath it: a point cannot become a detail of its own detail. Name a point outside its branch, or null to make it a root`,
          );
        }
      }
      const [row] = await tx
        .update(conversationNodes)
        .set({ parentId: act.parent, lastTouchedAt: now })
        .where(eq(conversationNodes.id, node.id))
        .returning();
      if (!row) throw new Error('conversations: reparenting a point returned no row');
      return row;
    }
  }
}

/**
 * Place an inbound message. Idempotent per (room, message, revision): a repeat of the same request
 * answers the nodes already made with `already`, a repeat with another body is refused
 * `TREE_PLACEMENT_REVISION_TAKEN` naming what that revision holds.
 */
export async function placeMessage(
  actorUserId: string,
  conversationId: string,
  req: PlaceRequest,
): Promise<TreeOutcome<PlaceView>> {
  try {
    return await db.transaction(async (tx) => {
      await lockXact(tx, 'conversationTree', conversationId);
      const channel = await channelOf(tx, conversationId);
      if (!channel) {
        return refuse(
          'TREE_MESSAGE_UNKNOWN',
          '/message',
          `conversation ${conversationId} does not exist`,
        );
      }
      const message = await messageOf(tx, conversationId, req.message);
      if (message?.role !== 'user') {
        return refuse(
          'TREE_MESSAGE_UNKNOWN',
          '/message',
          `${req.message} is no inbound message of this room: send the transcript id of a message a person wrote here (the \`message\` of what you were handed), never the chat server's own id`,
        );
      }
      const fingerprint = fingerprintOf(req.acts);
      const held = await tx
        .select()
        .from(conversationPlacements)
        .where(
          and(
            eq(conversationPlacements.conversationId, conversationId),
            eq(conversationPlacements.messageId, message.id),
            eq(conversationPlacements.revision, req.revision),
          ),
        )
        .orderBy(asc(conversationPlacements.ord));
      if (held.length > 0) {
        if (held.every((h) => h.fingerprint === fingerprint)) {
          const nodes = await nodesById(
            tx,
            held.map((h) => h.nodeId),
          );
          return {
            ok: true as const,
            value: {
              message: message.id,
              revision: req.revision,
              already: true,
              placed: held.flatMap((h) => {
                const node = nodes.get(h.nodeId);
                return node ? [{ act: h.act, node: nodeView(node) }] : [];
              }),
            },
          };
        }
        return refuse(
          'TREE_PLACEMENT_REVISION_TAKEN',
          '/revision',
          `revision ${req.revision} of message ${message.id} was placed already as ${held.map((h) => `${h.act} on ${h.nodeId}`).join(', ')}, and this request says otherwise. Place the message again as revision ${req.revision + 1}, or send the same acts to read this one back`,
        );
      }
      const placed: { act: PlaceView['placed'][number]['act']; node: NodeRow }[] = [];
      for (const [ord, act] of req.acts.entries()) {
        const node = await applyAct(tx, channel, message, act, `/acts/${ord}`);
        placed.push({ act: act.act, node });
        await tx.insert(conversationPlacements).values({
          conversationId,
          messageId: message.id,
          revision: req.revision,
          ord,
          act: act.act,
          nodeId: node.id,
          fingerprint,
          placedBy: actorUserId,
        });
      }
      const sameSubject = await sameSubjectOfOpened(
        tx,
        channel,
        placed.filter((p) => p.act === 'open').map((p) => p.node),
      );
      return {
        ok: true as const,
        value: {
          message: message.id,
          revision: req.revision,
          already: false,
          placed: placed.map((p) => ({ act: p.act, node: nodeView(p.node) })),
          ...(sameSubject.length > 0 ? { sameSubject } : {}),
        },
      };
    });
  } catch (err) {
    const aborted = abortedRefusals(err);
    if (aborted) return { ok: false, refusals: aborted };
    throw err;
  }
}

async function sameSubjectOfOpened(
  tx: Executor,
  channel: Channel,
  opened: readonly NodeRow[],
): Promise<NonNullable<PlaceView['sameSubject']>> {
  if (opened.length === 0) return [];
  const roots = await tx
    .select()
    .from(conversationNodes)
    .where(
      and(
        inArray(conversationNodes.conversationId, [channel.id, ...channel.siblings]),
        inArray(conversationNodes.state, ['open', 'waiting']),
        sql`${conversationNodes.parentId} IS NULL`,
      ),
    );
  const out: NonNullable<PlaceView['sameSubject']> = [];
  for (const node of opened) {
    for (const field of SUBJECT_FIELDS) {
      const value = node.fields[field];
      if (typeof value !== 'string' || value.trim() === '') continue;
      const alsoOn = roots
        .filter(
          (r) =>
            r.id !== node.id &&
            String(r.fields[field] ?? '')
              .trim()
              .toLowerCase() === value.trim().toLowerCase(),
        )
        .map((r) => r.id);
      if (alsoOn.length === 0) continue;
      out.push({
        node: node.id,
        subject: `${field} ${value}`,
        alsoOn,
        hint: `the new root and ${alsoOn.length} open root(s) carry ${field} ${value}: if it is one case, join them (act reparent on ${node.id} with parent ${alsoOn[0]}); if it is a separate point, leave it`,
      });
    }
  }
  return out;
}

async function nodesById(tx: Executor, ids: readonly string[]): Promise<Map<string, NodeRow>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(conversationNodes)
    .where(inArray(conversationNodes.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r]));
}

export type { TreeNodeView };
