// What the tree's writes and reads share (ISS-2039): the room a call is about, an inbound message of
// it, a person of it, the project a row is for, and the views the rows answer as.

import type {
  TreeAskView,
  TreeDecisionView,
  TreeNodeView,
  TreeRefusal,
  TreeVisibility,
} from '@forge/contracts/conversation-tree';
import { and, desc, eq, isNotNull, isNull, like, ne } from 'drizzle-orm';
import type {
  conversationAsks,
  conversationDecisions,
  conversationNodes,
} from '../db/schema-conversation-tree.js';
import {
  conversationMessages,
  conversationParticipants,
  conversations,
  conversationWindows,
} from '../db/schema-conversations.js';
import type { Executor } from './db-executor.js';
import { derivedScope } from './scope.js';
import {
  isArchived,
  namesPerson,
  personKeyOf,
  projectRefusalDetail,
  statementCopiesRefusal,
  visibilityOfShape,
} from './tree-rules.js';

export type TreeOutcome<T> = { ok: true; value: T } | { ok: false; refusals: TreeRefusal[] };

export const refuse = (
  code: TreeRefusal['code'],
  path: string,
  detail: string,
): TreeOutcome<never> => ({
  ok: false,
  refusals: [{ code, path, detail }],
});

const ABORTED = Symbol('treeAbort');

/** A refusal raised inside a transaction, to roll its writes back; the caller turns it into the outcome. */
export const treeAbort = (refusals: TreeRefusal[]): Error =>
  Object.assign(new Error(refusals.map((r) => r.code).join(',')), { [ABORTED]: refusals });

export const abortedRefusals = (err: unknown): TreeRefusal[] | null =>
  err instanceof Error ? ((err as { [ABORTED]?: TreeRefusal[] })[ABORTED] ?? null) : null;

export const abort = (code: TreeRefusal['code'], path: string, detail: string): never => {
  throw treeAbort([{ code, path, detail }]);
};

export interface Channel {
  id: string;
  shape: string;
  adapter: string;
  visibility: TreeVisibility;
  scope: string[];
  placed?: string | null;
  siblings: string[];
}

async function placedUnderOf(tx: Executor, conversationId: string, scope: string[]) {
  const rows = await tx
    .select({ projectId: conversationWindows.projectId })
    .from(conversationWindows)
    .where(eq(conversationWindows.conversationId, conversationId))
    .orderBy(desc(conversationWindows.openedAt))
    .limit(20);
  return rows.find((r) => scope.includes(r.projectId))?.projectId ?? null;
}

async function siblingsOf(
  tx: Executor,
  row: { id: string; adapter: string; shape: string; externalId: string },
): Promise<string[]> {
  if (row.shape !== 'group') return [];
  const [server, room, thread] = row.externalId.split(' ');
  if (!server || !room || thread === undefined) return [];
  const prefix = `${server} ${room} `.replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.adapter, row.adapter as 'web'),
        like(conversations.externalId, `${prefix}%`),
        ne(conversations.id, row.id),
      ),
    );
  return rows.map((r) => r.id).sort();
}

export async function channelOf(
  tx: Executor,
  conversationId: string,
  within?: string[],
): Promise<Channel | null> {
  const [row] = await tx
    .select({
      id: conversations.id,
      shape: conversations.shape,
      adapter: conversations.adapter,
      externalId: conversations.externalId,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (!row) return null;
  const scope = await derivedScope(conversationId, tx);
  return {
    id: row.id,
    shape: row.shape,
    adapter: row.adapter,
    visibility: visibilityOfShape(row.shape),
    scope: within ?? scope,
    placed: scope.length > 1 ? await placedUnderOf(tx, conversationId, scope) : (scope[0] ?? null),
    siblings: await siblingsOf(tx, row),
  };
}

// the answer may stand in another thread of the same chat room (ISS-2288 c133), never in another room
export async function answerInRoom(tx: Executor, conversationId: string, message: string) {
  if (await messageOf(tx, conversationId, message)) return true;
  const room = await channelOf(tx, conversationId);
  for (const thread of room?.siblings ?? []) if (await messageOf(tx, thread, message)) return true;
  return false;
}

export interface InboundMessage {
  id: string;
  seq: number;
  role: string;
  content: string;
  authorUserId: string | null;
  authorKey: string | null;
  createdAt: Date;
}

/** A message of this room by its transcript id, whatever its role. */
export async function messageOf(
  tx: Executor,
  conversationId: string,
  messageId: string,
): Promise<InboundMessage | null> {
  const [row] = await tx
    .select({
      id: conversationMessages.id,
      seq: conversationMessages.seq,
      role: conversationMessages.role,
      content: conversationMessages.content,
      authorUserId: conversationMessages.authorUserId,
      authorKey: conversationMessages.authorKey,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, messageId),
        eq(conversationMessages.conversationId, conversationId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function messagesByExternalId(
  tx: Executor,
  conversationId: string,
  externalId: string,
) {
  return tx
    .select({
      id: conversationMessages.id,
      seq: conversationMessages.seq,
      role: conversationMessages.role,
      externalId: conversationMessages.externalId,
      authorKey: conversationMessages.authorKey,
      authorLabel: conversationMessages.authorLabel,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.externalId, externalId),
      ),
    )
    .orderBy(conversationMessages.seq);
}

export interface RoomPerson {
  participantId: string;
  userId: string | null;
  externalKey: string | null;
  label: string | null;
  key: string;
}

/** The live people of a room, whoever wrote in it under a transport's key among them. */
export async function peopleOf(
  tx: Executor,
  channel: Pick<Channel, 'id' | 'adapter'>,
): Promise<RoomPerson[]> {
  const rows = await tx
    .select({
      id: conversationParticipants.id,
      userId: conversationParticipants.userId,
      externalKey: conversationParticipants.externalKey,
      label: conversationParticipants.label,
      removedAt: conversationParticipants.removedAt,
    })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, channel.id),
        eq(conversationParticipants.kind, 'person'),
      ),
    );
  const live = rows.filter((r) => r.removedAt === null);
  const listed = new Set(rows.map((r) => r.externalKey));
  for (const w of await writersOf(tx, channel.id)) {
    if (!listed.has(w.externalKey)) live.push({ ...w, removedAt: null });
  }
  return live.flatMap((r) => {
    const key = personKeyOf({
      userId: r.userId,
      externalKey: r.externalKey,
      adapter: channel.adapter,
    });
    return key
      ? [
          {
            participantId: r.id,
            userId: r.userId,
            externalKey: r.externalKey,
            label: r.label,
            key,
          },
        ]
      : [];
  });
}

async function writersOf(tx: Executor, conversationId: string) {
  const rows = await tx
    .selectDistinctOn([conversationMessages.authorKey], {
      externalKey: conversationMessages.authorKey,
      label: conversationMessages.authorLabel,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.role, 'user'),
        isNull(conversationMessages.authorUserId),
        isNotNull(conversationMessages.authorKey),
      ),
    )
    .orderBy(conversationMessages.authorKey, desc(conversationMessages.seq));
  return rows.flatMap((r) =>
    r.externalKey
      ? [{ id: r.externalKey, userId: null, externalKey: r.externalKey, label: r.label }]
      : [],
  );
}

/** The person a request names, by participant id, user id or external key; the refusal lists who the room holds. */
export async function resolvePerson(
  tx: Executor,
  channel: Pick<Channel, 'id' | 'adapter'>,
  named: string,
  path: string,
): Promise<{ person: RoomPerson } | { refusal: TreeRefusal }> {
  const people = await peopleOf(tx, channel);
  const found = people.find((p) => namesPerson(p, named));
  if (found) return { person: found };
  const held = people.map((p) => `${p.label ?? 'unnamed'} (${p.key})`).join(', ');
  return {
    refusal: {
      code: 'TREE_PERSON_UNKNOWN',
      path,
      detail: `${named} is no live person of this room: name one by participant id, user id, external key or the printed key (\`user:<id>\`, \`ext:<adapter>:<id>\`) the decisions read shows; the room holds ${held || 'no people it records'}`,
    },
  };
}

/** The project a row is for: the one named inside the room's scope, or the room's only one. */
export function projectOf(
  channel: Pick<Channel, 'scope' | 'placed'>,
  named: string | undefined,
  path: string,
): { project: string } | { refusal: TreeRefusal } {
  if (named) {
    if (channel.scope.includes(named)) return { project: named };
    return {
      refusal: {
        code: 'TREE_PROJECT_INVALID',
        path,
        detail: projectRefusalDetail(channel.scope, named, channel.placed),
      },
    };
  }
  const [only] = channel.scope;
  if (channel.scope.length === 1 && only) return { project: only };
  return {
    refusal: {
      code: 'TREE_PROJECT_INVALID',
      path,
      detail: projectRefusalDetail(channel.scope, undefined, channel.placed),
    },
  };
}

export const iso = (d: Date): string => d.toISOString();

export function nodeView(row: typeof conversationNodes.$inferSelect): TreeNodeView {
  return {
    id: row.id,
    conversation: row.conversationId,
    project: row.projectId,
    kind: row.kind,
    state: row.state,
    statement: row.statement,
    fields: row.fields,
    parent: row.parentId,
    visibility: row.visibility,
    bornMessage: row.bornMessageId,
    lastTouchedAt: iso(row.lastTouchedAt),
    createdAt: iso(row.createdAt),
    archiveMarkedAt: row.archiveMarkedAt ? iso(row.archiveMarkedAt) : null,
    archived: isArchived(row, new Date()),
  };
}

export function askView(row: typeof conversationAsks.$inferSelect): TreeAskView {
  return {
    id: row.id,
    conversation: row.conversationId,
    project: row.projectId,
    person: row.personKey,
    personLabel: row.personLabel,
    subject: row.subject,
    statement: row.statement,
    node: row.nodeId,
    state: row.state,
    visibility: row.visibility,
    reservedAt: iso(row.reservedAt),
    sentAt: row.sentAt ? iso(row.sentAt) : null,
    settledAt: row.settledAt ? iso(row.settledAt) : null,
  };
}

export const ruledAt = (row: { saidAt: Date | null; createdAt: Date }): Date =>
  row.saidAt ?? row.createdAt;

export function decisionView(row: typeof conversationDecisions.$inferSelect): TreeDecisionView {
  return {
    id: row.id,
    conversation: row.conversationId,
    project: row.projectId,
    scope: row.scope,
    subject: row.subject,
    statement: row.statement,
    conditions: row.conditions,
    decidedBy: row.decidedByKey,
    decidedByLabel: row.decidedByLabel,
    kind: row.kind,
    basis: row.basis,
    evidence: row.evidence,
    node: row.nodeId,
    state: row.state,
    visibility: row.visibility,
    supersededBy: row.supersededBy,
    decidedAt: iso(ruledAt(row)),
    recordedAt: iso(row.createdAt),
    sourceMessage: row.sourceMessageId,
    saidAt: row.saidAt ? iso(row.saidAt) : null,
  };
}

export type Evidence = { refusal: TreeRefusal } | { source: { id: string; saidAt: Date } };

export async function evidenceOf(
  tx: Executor,
  conversationId: string,
  person: RoomPerson,
  evidence: string[],
  statement: string,
): Promise<Evidence> {
  let source: { id: string; saidAt: Date } | null = null;
  for (const [i, id] of evidence.entries()) {
    const m = await messageOf(tx, conversationId, id);
    const byPerson =
      m &&
      m.role === 'user' &&
      ((m.authorUserId && m.authorUserId === person.userId) ||
        (person.externalKey && m.authorKey === person.externalKey));
    if (!m || !byPerson) {
      return {
        refusal: {
          code: 'TREE_DECISION_EVIDENCE_INVALID',
          path: `/evidence/${i}`,
          detail: `${id} is ${m ? `a message ${m.role === 'user' ? 'another person wrote' : `of the ${m.role}`}` : 'no message of this room'}: a decision stands on the transcript messages the person who decided wrote, so name those of ${person.label ?? person.key}`,
        },
      };
    }
    const copied = statementCopiesRefusal(statement, m.content, '/statement');
    if (copied) return { refusal: copied };
    if (!source || m.createdAt > source.saidAt) source = { id: m.id, saidAt: m.createdAt };
  }
  if (!source) {
    return {
      refusal: {
        code: 'TREE_DECISION_SOURCE_MISSING',
        path: '/evidence',
        detail: `a decision of ${person.label ?? person.key} names the message they said it in: send its transcript id in \`evidence\` (GET /api/conversations/${conversationId}/tree/message?externalId=<chat id> resolves a chat id). Its time is read from that message, never from when you record it`,
      },
    };
  }
  return { source };
}
