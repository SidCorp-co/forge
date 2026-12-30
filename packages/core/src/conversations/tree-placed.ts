// ISS-2227: a project a message was placed on reads that message, its branch and its decisions, and places it on, by its own credential.
import { and, eq, inArray, isNotNull, notInArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  conversationAsks,
  conversationNodes,
  conversationPlacements,
} from '../db/schema-conversation-tree.js';
import { forbidden } from '../middleware/route-errors.js';
import { actorFor, can, type ProjectPermission, projectResource } from '../permissions/index.js';
import { readableConversation, writableConversation } from './access.js';
import { type ConversationRow, getConversation } from './store.js';
import { ENDED_STATES } from './tree-rules.js';
import { channelOf } from './tree-shared.js';

export interface PlacedReach {
  projects: string[];
  messages: string[];
}

export interface RoomReach {
  row: ConversationRow;
  placed: PlacedReach | null;
}

async function placedReachOf(
  row: ConversationRow,
  userId: string,
  permission: ProjectPermission,
): Promise<PlacedReach | null> {
  if (row.shape === 'direct') return null;
  const placed = await db
    .select({ message: conversationPlacements.messageId, project: conversationNodes.projectId })
    .from(conversationPlacements)
    .innerJoin(conversationNodes, eq(conversationNodes.id, conversationPlacements.nodeId))
    .where(
      and(
        eq(conversationPlacements.conversationId, row.id),
        isNotNull(conversationNodes.projectId),
        notInArray(conversationNodes.state, [...ENDED_STATES]),
      ),
    );
  const projects: string[] = [];
  for (const project of new Set(placed.flatMap((p) => (p.project ? [p.project] : [])))) {
    if (await can(actorFor(userId), permission, projectResource(project))) projects.push(project);
  }
  if (projects.length === 0) return null;
  const messages = [
    ...new Set(
      placed.filter((p) => p.project && projects.includes(p.project)).map((p) => p.message),
    ),
  ];
  return { projects: projects.sort(), messages };
}

async function reachOf(
  id: string,
  userId: string | null | undefined,
  onBehalfOf: string | null | undefined,
  permission: ProjectPermission,
): Promise<RoomReach> {
  try {
    const row =
      permission === 'project.read'
        ? await readableConversation(id, userId, onBehalfOf)
        : await writableConversation(id, userId ?? '', onBehalfOf);
    return { row, placed: null };
  } catch (err) {
    const row = userId ? await getConversation(id) : null;
    const placed = row && userId ? await placedReachOf(row, userId, permission) : null;
    if (!row || !placed) throw err;
    return { row, placed };
  }
}

export const readableOrPlaced = (
  id: string,
  userId: string | null | undefined,
  onBehalfOf?: string | null,
) => reachOf(id, userId, onBehalfOf, 'project.read');

export const writableOrPlaced = (id: string, userId: string, onBehalfOf?: string | null) =>
  reachOf(id, userId, onBehalfOf, 'project.write');

export function outsidePlacement(id: string, placed: PlacedReach, what: string): never {
  throw forbidden(
    `conversation ${id} is about projects this credential does not reach; it reaches only the messages placed on project ${placed.projects.join(', ')} (${placed.messages.length} here), with their branches and the decisions citing them, and ${what} is not one of them. Read the room's other messages with a credential of the projects it is about.`,
  );
}

export async function nodeOfPlaced(
  conversationId: string,
  node: string,
  placed: PlacedReach,
): Promise<boolean> {
  const room = await channelOf(db, conversationId);
  const [row] = await db
    .select({ id: conversationNodes.id })
    .from(conversationNodes)
    .where(
      and(
        eq(conversationNodes.id, node),
        inArray(conversationNodes.conversationId, [conversationId, ...(room?.siblings ?? [])]),
        inArray(conversationNodes.projectId, placed.projects),
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function askProjectsOf(conversationId: string, askId?: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ project: conversationAsks.projectId })
    .from(conversationAsks)
    .where(
      and(
        eq(conversationAsks.conversationId, conversationId),
        askId ? eq(conversationAsks.id, askId) : undefined,
      ),
    );
  return rows.flatMap((r) => (r.project ? [r.project] : []));
}

const writes = async (userId: string, project: string) =>
  can(actorFor(userId), 'project.write', projectResource(project));

/**
 * Who may mark an ask sent or settle it (ISS-2288 c38, c133): a writer in the room, or a writer of the
 * ask's own project, a placed master included after the points placed on it there closed. A project
 * with a placement or an ask here is refused another project's ask by name; an unknown ask is the
 * ledger's to refuse.
 */
export async function writableAsk(
  id: string,
  askId: string,
  userId: string,
  onBehalfOf?: string | null,
): Promise<void> {
  const [own] = await askProjectsOf(id, askId);
  const notOurs = `ask ${askId}, which is another project's`;
  let placed: PlacedReach | null;
  try {
    ({ placed } = await writableOrPlaced(id, userId, onBehalfOf));
  } catch (err) {
    if (own && (await writes(userId, own))) return;
    for (const p of own ? await askProjectsOf(id) : [])
      if (await writes(userId, p))
        throw forbidden(`conversation ${id}: ${notOurs}; settle only your project's asks here`);
    throw err;
  }
  if (!placed || !own || placed.projects.includes(own) || (await writes(userId, own))) return;
  outsidePlacement(id, placed, notOurs);
}
