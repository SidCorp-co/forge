// What the issue read says of an issue's thread and history (ISS-2429): how many comments and
// activity entries it holds and the route that lists each. The read carries neither list, since a
// thread can run to hundreds of records; it never answers an empty list in their place, which a run
// read as an issue with no comments.

import { count, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { activityLog, comments } from '../db/schema.js';

/** Where a collection the issue read does not carry is read, and how many rows it holds there. */
export type ThreadPointer = { total: number; route: string };

/** The issue's comments and activity as counts and routes, each total the route's own count. */
export async function threadPointersOf(
  issueId: string,
): Promise<{ comments: ThreadPointer; activity: ThreadPointer }> {
  const [[said], [moved]] = await Promise.all([
    db.select({ n: count() }).from(comments).where(eq(comments.issueId, issueId)),
    db.select({ n: count() }).from(activityLog).where(eq(activityLog.issueId, issueId)),
  ]);
  return {
    comments: { total: Number(said?.n ?? 0), route: `/api/issues/${issueId}/comments` },
    activity: { total: Number(moved?.n ?? 0), route: `/api/issues/${issueId}/activity` },
  };
}
