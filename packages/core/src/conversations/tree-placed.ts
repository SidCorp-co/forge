// A room about several projects is read by a caller reaching them all; a project a message of it was placed
// on reads that message, its branch and the decisions on it, and places it on, by its own credential alone
// (ISS-2227 c1). The rest of the room stays its projects': this reach widens nothing beyond the placed messages.

import { and, eq, inArray, isNotNull, notInArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationNodes, conversationPlacements } from '../db/schema-conversation-tree.js';
import { forbidden } from '../middleware/route-errors.js';
import { actorFor, can, type ProjectPermission, projectResource } from '../permissions/index.js';
import { readableConversation, writableConversation } from './access.js';
import { type ConversationRow, getConversation } from './store.js';

export interface PlacedReach {
  /** The placed projects the caller holds the permission on. */
  projects: string[];
  /** The transcript ids of the room's messages placed on an open point of one of them. */
  messages: string[];
}

export interface RoomReach {
  row: ConversationRow;
  /** Null where the caller reaches the whole room; else what its placed projects reach. */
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
        notInArray(conversationNodes.state, ['closed', 'dropped']),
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

/** The room, read whole by a caller reaching its every project, or as far as its placed projects reach. */
export const readableOrPlaced = (
  id: string,
  userId: string | null | undefined,
  onBehalfOf?: string | null,
) => reachOf(id, userId, onBehalfOf, 'project.read');

/** The same for a write: a placed project's writer places its own messages on, and nothing else. */
export const writableOrPlaced = (id: string, userId: string, onBehalfOf?: string | null) =>
  reachOf(id, userId, onBehalfOf, 'project.write');

/** Refused by name: what a placed project reaches in this room, and that the message or point named is not of it. */
export function outsidePlacement(id: string, placed: PlacedReach, what: string): never {
  throw forbidden(
    `conversation ${id} is about projects this credential does not reach; it reaches only the messages placed on project ${placed.projects.join(', ')} (${placed.messages.length} here), with their branches and the decisions citing them, and ${what} is not one of them. Read the room's other messages with a credential of the projects it is about.`,
  );
}

/** Whether a point of the room is one of the placed projects'. */
export async function nodeOfPlaced(
  conversationId: string,
  node: string,
  placed: PlacedReach,
): Promise<boolean> {
  const [row] = await db
    .select({ id: conversationNodes.id })
    .from(conversationNodes)
    .where(
      and(
        eq(conversationNodes.id, node),
        eq(conversationNodes.conversationId, conversationId),
        inArray(conversationNodes.projectId, placed.projects),
      ),
    )
    .limit(1);
  return Boolean(row);
}
