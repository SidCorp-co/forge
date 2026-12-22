// The outstanding-asks ledger and the effective-decisions ledger (ISS-2039, REQ-143 BC-5, BC-6).
//
// Asks: a slot is reserved before a question is sent, so a crash between reserving and sending
// leaves a slot a person can read and settle, never a question sent twice. One outstanding ask per

import type {
  ArchiveRequest,
  RecordDecisionRequest,
  ReserveAskRequest,
  SentAskRequest,
  SettleAskRequest,
  TreeAskView,
  TreeDecisionView,
  TreeNodeView,
} from '@forge/contracts/conversation-tree';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import {
  conversationAsks,
  conversationDecisions,
  conversationNodes,
} from '../db/schema-conversation-tree.js';
import { lockXact } from '../lib/advisory-lock.js';
import { isUniqueViolation } from '../lib/db-errors.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import type { Executor } from './db-executor.js';
import {
  fingerprintOf,
  isEnded,
  keyOf,
  mayReplaceDecision,
  statementCopiesRefusal,
} from './tree-rules.js';
import {
  abort,
  askView,
  channelOf,
  decisionView,
  messageOf,
  nodeView,
  projectOf,
  refuse,
  resolvePerson,
  TreeAbort,
  type TreeOutcome,
} from './tree-shared.js';

const when = (d: Date | null) => (d ? d.toISOString() : 'unknown time');

function outstandingDetail(
  earlier: typeof conversationAsks.$inferSelect,
  label: string | null,
  conversationId: string,
): string {
  const here = earlier.conversationId === conversationId;
  return `${label ?? 'this person'} holds an outstanding ask on "${earlier.subject}" in this project: ask ${earlier.id}, ${earlier.state === 'sent' ? `sent at ${when(earlier.sentAt)}` : `reserved at ${when(earlier.reservedAt)} and not yet sent`}, in ${here ? 'this room' : earlier.visibility === 'private' ? 'a one-to-one room' : 'another room of this project'}${here ? ` (${earlier.statement})` : ''}. Do not ask again: wait for the answer. If the earlier question is dead, settle it first with POST /api/conversations/${earlier.conversationId}/tree/asks/${earlier.id}/settle`;
}

async function nodeIn(tx: Executor, conversationId: string, nodeId: string, path: string) {
  const [row] = await tx
    .select()
    .from(conversationNodes)
    .where(
      and(eq(conversationNodes.id, nodeId), eq(conversationNodes.conversationId, conversationId)),
    )
    .limit(1);
  if (!row) {
    return abort(
      'TREE_NODE_UNKNOWN',
      path,
      `node ${nodeId} is no point of this room's tree: read its points with GET /api/conversations/${conversationId}/tree/nodes`,
    );
  }
  return row;
}

async function askIn(tx: Executor, conversationId: string, askId: string) {
  const [row] = await tx
    .select()
    .from(conversationAsks)
    .where(and(eq(conversationAsks.id, askId), eq(conversationAsks.conversationId, conversationId)))
    .limit(1);
  if (!row) {
    return abort(
      'TREE_ASK_UNKNOWN',
      '/askId',
      `ask ${askId} was reserved in no room of this id: read this room's asks with GET /api/conversations/${conversationId}/tree/asks`,
    );
  }
  return row;
}

/**
 * Reserve the slot a question to a person holds, before it is sent. Refused
 * `TREE_ASK_OUTSTANDING`, naming the earlier ask, its state and its time, where the person holds an
 * outstanding ask on the subject already: in this room or any other. The earlier ask's wording is
 * not shown outside the room it was asked in; the subject is the caller's own. An ask naming no
 * point is refused the same way where the person holds any outstanding ask in this room, and
 * otherwise opens its own point, which waits on them.
 */
export async function reserveAsk(
  actorUserId: string,
  conversationId: string,
  req: ReserveAskRequest,
): Promise<TreeOutcome<TreeAskView>> {
  try {
    return await db.transaction(async (tx) => {
      await lockXact(tx, 'conversationTree', conversationId);
      const channel = await channelOf(tx, conversationId);
      if (!channel) {
        return refuse(
          'TREE_ASK_UNKNOWN',
          '/conversation',
          `conversation ${conversationId} does not exist`,
        );
      }
      const project = projectOf(channel, req.project, '/project');
      if ('refusal' in project) return { ok: false as const, refusals: [project.refusal] };
      const who = await resolvePerson(tx, channel, req.person, '/person');
      if ('refusal' in who) return { ok: false as const, refusals: [who.refusal] };
      if (req.node) {
        await nodeIn(tx, conversationId, req.node, '/node');
        const [onPoint] = await tx
          .select()
          .from(conversationAsks)
          .where(
            and(
              eq(conversationAsks.nodeId, req.node),
              eq(conversationAsks.personKey, who.person.key),
              inArray(conversationAsks.state, ['reserved', 'sent']),
            ),
          )
          .limit(1);
        if (onPoint) {
          return refuse(
            'TREE_ASK_OUTSTANDING',
            '/node',
            outstandingDetail(onPoint, who.person.label, conversationId),
          );
        }
      }
      let nodeId = req.node ?? null;
      let bornOf: string | null = null;
      if (!nodeId) {
        const [inRoom] = await tx
          .select()
          .from(conversationAsks)
          .where(
            and(
              eq(conversationAsks.conversationId, conversationId),
              eq(conversationAsks.personKey, who.person.key),
              inArray(conversationAsks.state, ['reserved', 'sent']),
            ),
          )
          .limit(1);
        if (inRoom) {
          return refuse(
            'TREE_ASK_OUTSTANDING',
            '/person',
            `${outstandingDetail(inRoom, who.person.label, conversationId)}. An ask naming no \`node\` is checked against every ask this person holds in this room; to ask something else of them now, name the point it belongs to in \`node\``,
          );
        }
        const [latest] = await tx
          .select({ id: conversationMessages.id })
          .from(conversationMessages)
          .where(eq(conversationMessages.conversationId, conversationId))
          .orderBy(desc(conversationMessages.seq))
          .limit(1);
        bornOf = latest?.id ?? null;
      }
      const subjectKey = keyOf(req.subject);
      let row: typeof conversationAsks.$inferSelect | undefined;
      try {
        // a savepoint: the unique index may refuse the insert, and that must not abort the transaction
        [row] = await tx.transaction(async (sp) => {
          if (!nodeId && bornOf) {
            const [point] = await sp
              .insert(conversationNodes)
              .values({
                conversationId,
                projectId: project.project,
                kind: 'wait',
                statement: req.subject,
                visibility: channel.visibility,
                bornMessageId: bornOf,
              })
              .returning({ id: conversationNodes.id });
            if (!point) throw new Error('conversations: opening the point of an ask returned no row');
            nodeId = point.id;
          }
          return sp
            .insert(conversationAsks)
            .values({
              conversationId,
              projectId: project.project,
              personKey: who.person.key,
              personLabel: who.person.label,
              subject: req.subject,
              subjectKey,
              statement: req.statement,
              nodeId,
              visibility: channel.visibility,
              reservedBy: actorUserId,
            })
            .returning();
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const [earlier] = await tx
          .select()
          .from(conversationAsks)
          .where(
            and(
              eq(conversationAsks.personKey, who.person.key),
              eq(conversationAsks.projectId, project.project),
              eq(conversationAsks.subjectKey, subjectKey),
              inArray(conversationAsks.state, ['reserved', 'sent']),
            ),
          )
          .limit(1);
        if (!earlier) throw err;
        return refuse(
          'TREE_ASK_OUTSTANDING',
          '/subject',
          outstandingDetail(earlier, who.person.label, conversationId),
        );
      }
      if (!row) throw new Error('conversations: reserving an ask returned no row');
      if (nodeId) {
        await tx
          .update(conversationNodes)
          .set({ state: 'waiting', lastTouchedAt: new Date() })
          .where(and(eq(conversationNodes.id, nodeId), eq(conversationNodes.state, 'open')));
      }
      return { ok: true as const, value: askView(row) };
    });
  } catch (err) {
    if (err instanceof TreeAbort) return { ok: false, refusals: err.refusals };
    throw err;
  }
}

/** The ask was sent: its slot stays held, now with the time and the transcript message that carried it. */
export async function markAskSent(
  conversationId: string,
  askId: string,
  req: SentAskRequest,
): Promise<TreeOutcome<TreeAskView>> {
  try {
    return await db.transaction(async (tx) => {
      await lockXact(tx, 'conversationTree', conversationId);
      const ask = await askIn(tx, conversationId, askId);
      if (ask.state === 'sent') return { ok: true as const, value: askView(ask) };
      if (ask.state !== 'reserved') {
        return refuse(
          'TREE_ASK_SETTLED',
          '/askId',
          `ask ${ask.id} is ${ask.state} (${when(ask.settledAt)}) and was not sent: reserve a new slot to ask again`,
        );
      }
      if (req.message) {
        const m = await messageOf(tx, conversationId, req.message);
        if (m?.role !== 'assistant') {
          return refuse(
            'TREE_MESSAGE_UNKNOWN',
            '/message',
            `${req.message} is no reply of yours in this room: name the transcript message that carried the question, or leave \`message\` out`,
          );
        }
      }
      const [row] = await tx
        .update(conversationAsks)
        .set({ state: 'sent', sentAt: new Date(), sentMessageId: req.message ?? null })
        .where(eq(conversationAsks.id, ask.id))
        .returning();
      if (!row) throw new Error('conversations: marking an ask sent returned no row');
      return { ok: true as const, value: askView(row) };
    });
  } catch (err) {
    if (err instanceof TreeAbort) return { ok: false, refusals: err.refusals };
    throw err;
  }
}

/** Settle an ask (answered, withdrawn or expired): its slot is free again, and a point it kept waiting opens. */
export async function settleAsk(
  conversationId: string,
  askId: string,
  req: SettleAskRequest,
): Promise<TreeOutcome<TreeAskView>> {
  try {
    return await db.transaction(async (tx) => {
      await lockXact(tx, 'conversationTree', conversationId);
      const ask = await askIn(tx, conversationId, askId);
      if (ask.state !== 'reserved' && ask.state !== 'sent') {
        return refuse(
          'TREE_ASK_SETTLED',
          '/askId',
          `ask ${ask.id} was settled as ${ask.state} at ${when(ask.settledAt)}`,
        );
      }
      if (req.message) {
        const m = await messageOf(tx, conversationId, req.message);
        if (!m) {
          return refuse(
            'TREE_MESSAGE_UNKNOWN',
            '/message',
            `${req.message} is no message of this room: name the transcript message that answered, or leave \`message\` out`,
          );
        }
      }
      const now = new Date();
      const [row] = await tx
        .update(conversationAsks)
        .set({ state: req.state, settledAt: now, settledMessageId: req.message ?? null })
        .where(eq(conversationAsks.id, ask.id))
        .returning();
      if (!row) throw new Error('conversations: settling an ask returned no row');
      if (ask.nodeId) {
        await tx
          .update(conversationNodes)
          .set({ state: 'open', lastTouchedAt: now })
          .where(and(eq(conversationNodes.id, ask.nodeId), eq(conversationNodes.state, 'waiting')));
      }
      return { ok: true as const, value: askView(row) };
    });
  } catch (err) {
    if (err instanceof TreeAbort) return { ok: false, refusals: err.refusals };
    throw err;
  }
}

/**
 * Record what a person decided, on the messages they wrote. The first decision on a subject stands;
 * a later one replaces it only if it is the same person's or a project administrator's, and
 * otherwise is refused naming the standing decision (`TREE_DECISION_NOT_YOURS`). The same decision
 * recorded again answers the standing one and writes nothing.
 */
export async function recordDecision(
  actorUserId: string,
  conversationId: string,
  req: RecordDecisionRequest,
): Promise<TreeOutcome<TreeDecisionView & { already: boolean; replaced: string | null }>> {
  try {
    return await db.transaction(async (tx) => {
      await lockXact(tx, 'conversationTree', conversationId);
      const channel = await channelOf(tx, conversationId);
      if (!channel) {
        return refuse(
          'TREE_NODE_UNKNOWN',
          '/conversation',
          `conversation ${conversationId} does not exist`,
        );
      }
      const project = projectOf(channel, req.project, '/project');
      if ('refusal' in project) return { ok: false as const, refusals: [project.refusal] };
      const who = await resolvePerson(tx, channel, req.decidedBy, '/decidedBy');
      if ('refusal' in who) return { ok: false as const, refusals: [who.refusal] };
      const person = who.person;

      // the evidence: inbound messages of this room, each written by the person who decided
      const evidence = [...new Set(req.evidence)];
      for (const [i, id] of evidence.entries()) {
        const m = await messageOf(tx, conversationId, id);
        const byPerson =
          m &&
          m.role === 'user' &&
          ((m.authorUserId && m.authorUserId === person.userId) ||
            (person.externalKey && m.authorKey === person.externalKey));
        if (!m || !byPerson) {
          return refuse(
            'TREE_DECISION_EVIDENCE_INVALID',
            `/evidence/${i}`,
            `${id} is ${m ? `a message ${m.role === 'user' ? 'another person wrote' : `of the ${m.role}`}` : 'no message of this room'}: a decision stands on the transcript messages the person who decided wrote, so name those of ${person.label ?? person.key}`,
          );
        }
        const copied = statementCopiesRefusal(req.statement, m.content, '/statement');
        if (copied) return { ok: false as const, refusals: [copied] };
      }
      const node = req.node ? await nodeIn(tx, conversationId, req.node, '/node') : null;
      const scope = req.scope ?? 'project';
      const scopeKey = keyOf(scope);
      const subjectKey = keyOf(req.subject);

      const [standing] = await tx
        .select()
        .from(conversationDecisions)
        .where(
          and(
            eq(conversationDecisions.projectId, project.project),
            eq(conversationDecisions.scopeKey, scopeKey),
            eq(conversationDecisions.subjectKey, subjectKey),
            eq(conversationDecisions.state, 'effective'),
          ),
        )
        .limit(1);
      if (standing) {
        const same =
          standing.decidedByKey === person.key &&
          fingerprintOf([standing.statement, [...standing.evidence].sort()]) ===
            fingerprintOf([req.statement, [...evidence].sort()]);
        if (same) {
          return {
            ok: true as const,
            value: { ...decisionView(standing), already: true, replaced: null },
          };
        }
        const admin =
          person.userId !== null &&
          (await can(actorFor(person.userId), 'project.admin', projectResource(project.project)));
        if (
          !mayReplaceDecision({
            standingDecidedByKey: standing.decidedByKey,
            newDecidedByKey: person.key,
            newDeciderIsProjectAdmin: admin,
          })
        ) {
          const own = standing.conversationId === conversationId;
          return refuse(
            'TREE_DECISION_NOT_YOURS',
            '/decidedBy',
            `"${standing.subject}" was decided by ${standing.decidedByLabel ?? standing.decidedByKey} at ${when(standing.createdAt)}${own ? `: ${standing.statement}` : ''} (decision ${standing.id}), and ${person.label ?? person.key} is neither them nor an administrator of the project, so this does not replace it. The decision holds; a message that contradicts it is not a new decision. Ask the person who decided, or the project's owner`,
          );
        }
      }
      const now = new Date();
      // the effective index admits one row: the standing one steps aside first, in this transaction
      if (standing) {
        await tx
          .update(conversationDecisions)
          .set({ state: 'superseded', supersededAt: now })
          .where(eq(conversationDecisions.id, standing.id));
      }
      const nodeId = node?.id ?? standing?.nodeId ?? null;
      const [row] = await tx
        .insert(conversationDecisions)
        .values({
          conversationId,
          projectId: project.project,
          scope,
          scopeKey,
          subject: req.subject,
          subjectKey,
          kind: req.kind ?? null,
          kindKey: req.kind ? keyOf(req.kind) : null,
          statement: req.statement,
          conditions: req.conditions ?? null,
          decidedByKey: person.key,
          decidedByLabel: person.label,
          decidedByUserId: person.userId,
          evidence,
          nodeId,
          visibility: channel.visibility,
          recordedBy: actorUserId,
        })
        .returning();
      if (!row) throw new Error('conversations: recording a decision returned no row');
      if (standing) {
        await tx
          .update(conversationDecisions)
          .set({ supersededBy: row.id })
          .where(eq(conversationDecisions.id, standing.id));
        // the point the old decision stood on, if the new one does not continue it, is closed with it
        if (standing.nodeId && standing.nodeId !== nodeId) {
          await tx
            .update(conversationNodes)
            .set({ state: 'closed', closedAt: now, lastTouchedAt: now })
            .where(eq(conversationNodes.id, standing.nodeId));
        }
      }
      if (nodeId) {
        await tx
          .update(conversationNodes)
          .set({ state: 'decided', lastTouchedAt: now })
          .where(eq(conversationNodes.id, nodeId));
      }
      return {
        ok: true as const,
        value: { ...decisionView(row), already: false, replaced: standing?.id ?? null },
      };
    });
  } catch (err) {
    if (err instanceof TreeAbort) return { ok: false, refusals: err.refusals };
    throw err;
  }
}

/**
 * Put the archive marker on a closed or dropped point, or take it off (REQ-143 BC-8, archive v1).
 * The marker is the agent's act, never the clock's: the point leaves the default read only once it
 * also carries the marker and has been idle one interval. An open point and a point an ask still
 * waits on are refused by name, so an ask waiting on a person is never archived. Nothing is deleted
 * and no decision is touched: a decision stands whatever happens to the point it was made on.
 */
export async function markArchive(
  conversationId: string,
  nodeId: string,
  req: ArchiveRequest,
): Promise<TreeOutcome<TreeNodeView>> {
  try {
    return await db.transaction(async (tx) => {
      await lockXact(tx, 'conversationTree', conversationId);
      const node = await nodeIn(tx, conversationId, nodeId, '/node');
      if (req.marked) {
        if (!isEnded(node.state)) {
          return refuse(
            'TREE_ARCHIVE_NOT_CLOSED',
            '/node',
            `point ${node.id} is ${node.state}: only a closed or dropped point takes an archive marker. Close it with a place act first (its decision, if any, stands whatever becomes of the point)`,
          );
        }
        const [waiting] = await tx
          .select({
            id: conversationAsks.id,
            state: conversationAsks.state,
            at: conversationAsks.reservedAt,
          })
          .from(conversationAsks)
          .where(
            and(
              eq(conversationAsks.nodeId, node.id),
              inArray(conversationAsks.state, ['reserved', 'sent']),
            ),
          )
          .limit(1);
        if (waiting) {
          return refuse(
            'TREE_ARCHIVE_ASK_WAITING',
            '/node',
            `ask ${waiting.id} (${waiting.state}, reserved ${when(waiting.at)}) still waits on a person at point ${node.id}: it is never archived while an ask waits. Settle the ask first if it is dead`,
          );
        }
      }
      const [row] = await tx
        .update(conversationNodes)
        .set({ archiveMarkedAt: req.marked ? (node.archiveMarkedAt ?? new Date()) : null })
        .where(eq(conversationNodes.id, node.id))
        .returning();
      if (!row) throw new Error('conversations: marking a point for the archive returned no row');
      return { ok: true as const, value: nodeView(row) };
    });
  } catch (err) {
    if (err instanceof TreeAbort) return { ok: false, refusals: err.refusals };
    throw err;
  }
}
