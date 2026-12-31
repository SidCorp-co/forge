// Whether each message of a room's action list was answered, apart from its filing (ISS-2400 c6), by the
// owed list's own rule (`thread-answer.ts:postSettlesOwed`) over every record of the chat room.

import type {
  SupportActionAnswer,
  SupportActionFiling,
  SupportActionPostRef,
} from '@forge/contracts/support';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema-projects.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { OWED_STALE_AFTER_MS } from './master-voice-owed.js';
import { placedPointsOf, placedProjectsFrom } from './placed-owner.js';
import { receiverMarkOf } from './receiver-state.js';
import type { ActionRow } from './store.js';
import {
  answersOfRow,
  answersThread,
  postAnswersOf,
  postProjectOf,
  postPromisedOf,
  postReadOf,
  postSettlesOwed,
  settlesNamedOnly,
} from './thread-answer.js';

const isMessage = (r: ActionRow) => r.kind === 'message_in' && r.actorKind === 'member';

export function filingOf(r: ActionRow): SupportActionFiling | null {
  if (r.kind !== 'message_in') return null;
  const mark = receiverMarkOf(r.output);
  if (!mark) return null;
  if (mark.state === 'failed')
    return {
      state: 'failed',
      note: `Forge could not file this message to a project${mark.cause ? ` (${mark.cause})` : ''}. This is a filing failure only: whether it was answered is \`answer\`.`,
    };
  if (mark.state !== 'placed')
    return { state: 'waiting', note: 'Waiting to be filed to a project.' };
  return (r.output as { receiver?: { answered?: boolean } } | null)?.receiver?.answered
    ? {
        state: 'not_needed',
        note: 'Never filed to a project: it was answered, so none is owed it.',
      }
    : { state: 'filed', note: 'Filed to a project.' };
}

export async function answersOfMessages(
  rid: string,
  rows: readonly ActionRow[],
  now: Date = new Date(),
): Promise<Map<string, SupportActionAnswer>> {
  const out = new Map<string, SupportActionAnswer>();
  const messages = rows.filter(isMessage);
  if (messages.length === 0) return out;
  const oldest = new Date(Math.min(...messages.map((m) => m.createdAt.getTime())));
  const [posts, points] = await Promise.all([
    db
      .select({
        id: supportActions.id,
        messageId: supportActions.externalId,
        thread: supportActions.thread,
        at: supportActions.createdAt,
        tool: supportActions.tool,
        named: sql<unknown>`${postAnswersOf}`,
        project: sql<string | null>`${postProjectOf}`,
        promised: sql<boolean>`${postPromisedOf}`,
      })
      .from(supportActions)
      .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
      .where(
        and(
          eq(supportRooms.rid, rid),
          inArray(supportActions.thread, [...new Set(messages.map((m) => m.thread))]),
          gt(supportActions.createdAt, oldest),
          answersThread,
        ),
      )
      .orderBy(supportActions.createdAt),
    placedPointsOf(messages),
  ]);
  const placed = placedProjectsFrom(messages, points);
  const owedTo = new Map<string, string[]>();
  for (const m of messages) {
    const voiced = answersOfRow(
      (m.output as { voiced?: { projects?: unknown } } | null)?.voiced?.projects,
    );
    owedTo.set(m.id, [...new Set([...voiced, ...(placed.get(m.id) ?? [])])]);
  }
  const ids = [...new Set([...owedTo.values()].flat())];
  const slugs = new Map(
    ids.length === 0
      ? []
      : (
          await db
            .select({ id: projects.id, slug: projects.slug })
            .from(projects)
            .where(inArray(projects.id, ids))
        ).map((p) => [p.id, p.slug]),
  );
  const ref = (p: (typeof posts)[number]): SupportActionPostRef => ({
    id: p.id,
    messageId: p.messageId,
    at: p.at.toISOString(),
  });
  for (const m of messages) {
    const projectsOwed = owedTo.get(m.id) ?? [];
    const handed = receiverMarkOf(m.output)?.at;
    const message = {
      id: m.id,
      createdAt: m.createdAt,
      handedAt: handed && !Number.isNaN(Date.parse(handed)) ? new Date(handed) : undefined,
      projects: projectsOwed,
    };
    const later = posts.filter((p) => p.thread === m.thread && p.at > m.createdAt);
    const settled = later.find((p) => postSettlesOwed(postReadOf(p), message));
    if (settled) {
      out.set(m.id, { state: 'answered', post: ref(settled) });
      continue;
    }
    const unnamed = later.find(
      (p) => settlesNamedOnly(p.tool) && answersOfRow(p.named).length === 0 && !p.promised,
    );
    if (unnamed) out.set(m.id, { state: 'unclear', post: ref(unnamed) });
    else if (projectsOwed.length > 0)
      out.set(m.id, {
        state: 'owed',
        to: projectsOwed.map((p) => slugs.get(p) ?? p),
        pastOwedList: now.getTime() - m.createdAt.getTime() > OWED_STALE_AFTER_MS,
      });
    else out.set(m.id, { state: 'none' });
  }
  return out;
}
