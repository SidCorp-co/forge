// ISS-1535 c11: an agent a channel record marks a bot, or a switch's outside agent, answers on a member account; a mark in one group of a binding holds in all.

import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  supportActions,
  supportChannelMembers,
  supportChannels,
  supportRooms,
} from '../db/schema-support.js';
import { supportChannelSwitches } from '../db/schema-support-switches.js';

export type WriterTest = (key: string | null, label: string | null) => boolean;

export async function agentWritersAt(scope: {
  projectIds: readonly string[];
  rids: readonly string[];
}): Promise<WriterTest> {
  if (scope.rids.length === 0 || scope.projectIds.length === 0) return () => false;
  const outside = await db
    .select({ key: supportChannelSwitches.outsideBotUserId })
    .from(supportChannelSwitches)
    .where(inArray(supportChannelSwitches.rid, [...scope.rids]));
  const recorded = await db
    .select({ name: supportChannelMembers.username })
    .from(supportChannelMembers)
    .innerJoin(supportChannels, eq(supportChannels.id, supportChannelMembers.channelId))
    .where(
      and(
        inArray(supportChannels.projectId, [...scope.projectIds]),
        inArray(supportChannels.rid, [...scope.rids]),
        sql`'bot' = ANY(${supportChannelMembers.roles})`,
      ),
    );
  const keys = new Set(outside.map((o) => o.key));
  const names = new Set(recorded.map((r) => r.name.toLowerCase()));
  return (key, label) =>
    (key !== null && (keys.has(key) || names.has(key.toLowerCase()))) ||
    (label !== null && names.has(label.toLowerCase()));
}

export async function agentWritersOfBindings(bindingIds: readonly string[]): Promise<WriterTest> {
  if (bindingIds.length === 0) return () => false;
  const rooms = await db
    .select({ projectId: supportRooms.projectId, rid: supportRooms.rid })
    .from(supportRooms)
    .where(inArray(supportRooms.bindingId, [...bindingIds]));
  return agentWritersAt({
    projectIds: [...new Set(rooms.map((r) => r.projectId))],
    rids: [...new Set(rooms.map((r) => r.rid))],
  });
}

export async function memberLinesOf(
  projectId: string,
  since: Date,
  until: Date,
): Promise<{ members: number; byAgent: { length: number }[] }> {
  const written = await db
    .select({
      key: supportActions.actorKey,
      label: supportActions.actorLabel,
      length: sql<number>`coalesce(char_length(${supportActions.input}->>'text'), 0)::int`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
      ),
    );
  const bindings = await db
    .selectDistinct({ id: supportRooms.bindingId })
    .from(supportRooms)
    .where(eq(supportRooms.projectId, projectId));
  const isAgent = await agentWritersOfBindings(bindings.map((b) => b.id));
  const byAgent = written.filter((w) => isAgent(w.key, w.label));
  return { members: written.length - byAgent.length, byAgent };
}
