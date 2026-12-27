/** The one writer and reader of `client_seats`. */

import type { ClientSeatHolder } from '@forge/contracts/client-seat';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { clientSeats, users } from '../db/schema.js';

export async function seatProjectIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ projectId: clientSeats.projectId })
    .from(clientSeats)
    .where(eq(clientSeats.userId, userId));
  return rows.map((r) => r.projectId);
}

export async function holdsSeat(userId: string, projectId: string): Promise<boolean> {
  const rows = await db
    .select({ userId: clientSeats.userId })
    .from(clientSeats)
    .where(and(eq(clientSeats.userId, userId), eq(clientSeats.projectId, projectId)))
    .limit(1);
  return rows.length > 0;
}

export async function addSeat(projectId: string, userId: string, grantedBy: string): Promise<void> {
  await db.insert(clientSeats).values({ projectId, userId, grantedBy }).onConflictDoNothing();
}

/** False where the person held no seat there. */
export async function removeSeat(projectId: string, userId: string): Promise<boolean> {
  const gone = await db
    .delete(clientSeats)
    .where(and(eq(clientSeats.projectId, projectId), eq(clientSeats.userId, userId)))
    .returning({ userId: clientSeats.userId });
  return gone.length > 0;
}

export async function seatHolders(projectId: string): Promise<ClientSeatHolder[]> {
  const seats = await db
    .select({ userId: clientSeats.userId, createdAt: clientSeats.createdAt })
    .from(clientSeats)
    .where(eq(clientSeats.projectId, projectId))
    .orderBy(asc(clientSeats.createdAt));
  if (seats.length === 0) return [];
  const people = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(
      inArray(
        users.id,
        seats.map((s) => s.userId),
      ),
    );
  const email = new Map(people.map((p) => [p.id, p.email]));
  return seats.map((s) => ({
    userId: s.userId,
    email: email.get(s.userId) ?? '',
    createdAt: s.createdAt.toISOString(),
  }));
}
