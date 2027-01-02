// Who an ask was put to, read from the record and never guessed (ISS-1985 criterion 8).

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { projects } from '../db/schema-projects.js';
import { assistantSpeakerLinks } from '../db/schema-speaker-links.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportConfigOf } from './grants.js';

export async function roomOwnerLabel(roomId: string): Promise<string | null> {
  const [room] = await db.select().from(supportRooms).where(eq(supportRooms.id, roomId)).limit(1);
  if (!room) return null;
  const owner = (await supportConfigOf(room))?.grants?.owner;
  if (!owner) return null;
  const [last] = await db
    .select({ label: supportActions.actorLabel })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        eq(supportActions.actorKey, owner),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return last?.label?.trim() || null;
}

export async function askedPersonOf(m: {
  to: string | null;
  ofKind?: string | null;
  ofLabel?: string | null;
  roomId: string;
}): Promise<string | null> {
  return (
    m.to?.trim() ||
    (m.ofKind === 'member' ? m.ofLabel?.trim() : null) ||
    (await roomOwnerLabel(m.roomId))
  );
}

export async function askedOfTheOwner(person: string, at: { projectId: string }): Promise<boolean> {
  const who = person.replace(/^@/, '').trim().toLowerCase();
  const rows = await db
    .select({
      name: users.displayName,
      email: users.email,
      chat: assistantSpeakerLinks.externalLabel,
    })
    .from(projects)
    .innerJoin(users, eq(users.id, projects.createdBy))
    .leftJoin(assistantSpeakerLinks, eq(assistantSpeakerLinks.userId, users.id))
    .where(eq(projects.id, at.projectId));
  const names = rows.flatMap((r) => [r.name, r.email, r.email.split('@')[0], r.chat]);
  return names.some((n) => n?.replace(/^@/, '').trim().toLowerCase() === who);
}

export async function lastMemberIn(rid: string, thread: string): Promise<string | null> {
  const [last] = await db
    .select({ label: supportActions.actorLabel })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return last?.label?.trim() || null;
}

const MENTION = /(?:^|[\s(])@([\w.-]{2,})/gu;

export async function mentionedMemberIn(roomId: string, text: string): Promise<string | null> {
  const names = [...text.matchAll(MENTION)].map((m) => String(m[1]).toLowerCase());
  if (names.length === 0) return null;
  const labels = await db
    .selectDistinct({ label: supportActions.actorLabel })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    );
  for (const name of names) {
    const hit = labels.find((l) => l.label?.trim().toLowerCase() === name);
    if (hit?.label) return hit.label.trim();
  }
  return null;
}
