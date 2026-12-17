// The thread-level reads behind the master's context door (ISS-1885, REQ-128 BC-8): the thread's first
// message, the messages its lines quote, and the feedback and issues it became with their attached
// files. Read only; each text passes the room's own secret scrub (`master-context.ts` composes them).

import { feedbackKey } from '@forge/contracts/feedback';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback, feedbackAttachments, feedbackRouteIssues } from '../db/schema-feedback.js';
import { issueAttachments, issues } from '../db/schema-issues.js';
import { supportActions, supportFeedbackLinks } from '../db/schema-support.js';
import { fetchMessage } from '../integrations/rocketchat/index.js';
import { issueKeysAndTitles } from '../issues/index.js';
import { scrubUnlessVoiced } from './master-voice.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';

/** How many quoted messages are followed, and how deep a quote of a quote goes. */
const QUOTES_MAX = 5;
const QUOTE_DEPTH = 2;
const ATTACHMENTS_MAX = 20;

export const clip = (text: string, to: number) =>
  text.length > to ? `${text.slice(0, to - 1)}…` : text;

export interface ContextLine {
  by: 'member' | 'agent' | 'master' | 'core';
  name?: string;
  at: string;
  text: string;
  /** The chat message id, where the record holds one. */
  id?: string;
}

export interface QuotedMessage extends ContextLine {
  /** The id the line quotes, so the master finds the line that quoted it. */
  quotedBy: string;
  /** Where it was read from: the project's own record or the chat server. */
  from: 'record' | 'chat';
}

export interface LinkedFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** The path that returns its bytes to a member of the project (`forge-runner api <url>`). */
  url: string;
}

export interface LinkedItem {
  key: string;
  title: string;
  /** `feedback` or `issue`. */
  kind: 'feedback' | 'issue';
  status: string | null;
  files: LinkedFile[];
}

export const asLine = (
  p: { by: ContextLine['by']; name?: string | undefined; at: string; text: string },
  id?: string,
): ContextLine => ({
  by: p.by,
  ...(p.name ? { name: p.name } : {}),
  at: p.at,
  text: p.text,
  ...(id ? { id } : {}),
});

/** The thread's first message: the record's own line for it, else the chat server's, scrubbed for the room. */
export async function rootOf(room: RoomRow, thread: string): Promise<ContextLine | null> {
  const [held] = await db
    .select({
      input: supportActions.input,
      label: supportActions.actorLabel,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.externalId, thread),
        eq(supportActions.kind, 'message_in'),
      ),
    )
    .limit(1);
  const text = (held?.input as { text?: unknown } | null)?.text;
  if (held && typeof text === 'string') {
    return asLine(
      {
        by: 'member',
        name: held.label ?? 'member',
        at: held.at.toISOString(),
        text: await scrubUnlessVoiced(room, text),
      },
      thread,
    );
  }
  const { auth } = await roomAuth(room);
  const message = await fetchMessage(auth, thread);
  if (!message || message.isSystem) return null;
  return asLine(
    {
      by: 'member',
      name: message.username,
      at: message.ts,
      text: await scrubUnlessVoiced(room, message.text),
    },
    thread,
  );
}

/** One message by its chat id: the project's record of it in any room it reaches, else the chat server. */
async function messageById(
  rooms: readonly RoomRow[],
  id: string,
): Promise<{ line: ContextLine; from: 'record' | 'chat'; replyTo: string | null } | null> {
  const [held] = await db
    .select({
      roomId: supportActions.roomId,
      kind: supportActions.kind,
      input: supportActions.input,
      label: supportActions.actorLabel,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        eq(supportActions.externalId, id),
        inArray(supportActions.kind, ['message_in', 'reply', 'routed']),
      ),
    )
    .orderBy(asc(supportActions.createdAt))
    .limit(1);
  const input = held?.input as { text?: unknown; replyTo?: unknown } | null;
  const home = held ? rooms.find((r) => r.id === held.roomId) : undefined;
  if (held && home && typeof input?.text === 'string') {
    return {
      line: asLine(
        {
          by: held.kind === 'message_in' ? 'member' : 'agent',
          name: held.label ?? undefined,
          at: held.at.toISOString(),
          text: await scrubUnlessVoiced(home, input.text),
        },
        id,
      ),
      from: 'record',
      replyTo: typeof input.replyTo === 'string' ? input.replyTo : null,
    };
  }
  for (const room of rooms) {
    const { auth } = await roomAuth(room);
    const message = await fetchMessage(auth, id);
    if (!message || message.isSystem || (message.rid && message.rid !== room.rid)) continue;
    return {
      line: asLine(
        {
          by: 'member',
          name: message.username,
          at: message.ts,
          text: await scrubUnlessVoiced(room, message.text),
        },
        id,
      ),
      from: 'chat',
      replyTo: null,
    };
  }
  return null;
}

/** What the lines of a thread quote, as the lines recorded them (`input.replyTo`), newest first. */
export async function quotedIn(rooms: readonly RoomRow[], room: RoomRow, thread: string) {
  const rows = await db
    .select({
      id: supportActions.externalId,
      replyTo: sql<string | null>`${supportActions.input}->>'replyTo'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.input}->>'replyTo' IS NOT NULL`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(QUOTES_MAX * 2);
  const out: QuotedMessage[] = [];
  const seen = new Set<string>([thread]);
  let frontier = rows.flatMap((r) => (r.replyTo && r.id ? [{ by: r.id, id: r.replyTo }] : []));
  for (let depth = 0; depth < QUOTE_DEPTH && frontier.length > 0; depth++) {
    const next: { by: string; id: string }[] = [];
    for (const { by, id } of frontier) {
      if (out.length >= QUOTES_MAX || seen.has(id)) continue;
      seen.add(id);
      const found = await messageById(rooms, id);
      if (!found) continue;
      out.push({ ...found.line, quotedBy: by, from: found.from });
      if (found.replyTo) next.push({ by: id, id: found.replyTo });
    }
    frontier = next;
  }
  return out;
}

const fileOf = (projectId: string, fb: number, a: typeof feedbackAttachments.$inferSelect) => ({
  id: a.id,
  name: a.name,
  mime: a.mime,
  size: a.size,
  url: `/api/projects/${projectId}/feedback/${feedbackKey(fb)}/attachments/${a.id}`,
});

/** The feedback filed from the thread and the issues it became, each with the files already attached. */
export async function linkedTo(
  projectId: string,
  rooms: readonly RoomRow[],
  thread: string,
): Promise<LinkedItem[]> {
  const links = await db
    .select({
      id: feedback.id,
      seq: feedback.fbSeq,
      title: feedback.title,
      issueId: feedback.issueId,
      phase: supportFeedbackLinks.lastPhase,
    })
    .from(supportFeedbackLinks)
    .innerJoin(feedback, eq(feedback.id, supportFeedbackLinks.feedbackId))
    .where(
      and(
        inArray(
          supportFeedbackLinks.roomId,
          rooms.map((r) => r.id),
        ),
        eq(supportFeedbackLinks.thread, thread),
      ),
    )
    .orderBy(asc(supportFeedbackLinks.createdAt));
  if (links.length === 0) return [];
  const files = await db
    .select()
    .from(feedbackAttachments)
    .where(
      inArray(
        feedbackAttachments.feedbackId,
        links.map((l) => l.id),
      ),
    )
    .orderBy(asc(feedbackAttachments.createdAt));
  const routed = await db
    .select({ feedbackId: feedbackRouteIssues.feedbackId, issueId: feedbackRouteIssues.issueId })
    .from(feedbackRouteIssues)
    .where(
      inArray(
        feedbackRouteIssues.feedbackId,
        links.map((l) => l.id),
      ),
    );
  const issueIds = [
    ...new Set([
      ...routed.map((r) => r.issueId),
      ...links.flatMap((l) => (l.issueId ? [l.issueId] : [])),
    ]),
  ];
  const named = await issueKeysAndTitles(projectId, issueIds);
  const issueRows = issueIds.length
    ? await db
        .select({ id: issues.id, status: issues.status })
        .from(issues)
        .where(inArray(issues.id, issueIds))
    : [];
  const issueFiles = issueIds.length
    ? await db
        .select()
        .from(issueAttachments)
        .where(inArray(issueAttachments.issueId, issueIds))
        .orderBy(asc(issueAttachments.createdAt))
    : [];
  const items: LinkedItem[] = links.map((l) => ({
    key: feedbackKey(l.seq),
    title: l.title,
    kind: 'feedback',
    status: l.phase,
    files: files
      .filter((f) => f.feedbackId === l.id)
      .slice(0, ATTACHMENTS_MAX)
      .map((f) => fileOf(projectId, l.seq, f)),
  }));
  for (const id of issueIds) {
    const n = named.get(id);
    if (!n) continue;
    items.push({
      key: n.key,
      title: n.title,
      kind: 'issue',
      status: issueRows.find((r) => r.id === id)?.status ?? null,
      files: issueFiles
        .filter((f) => f.issueId === id)
        .slice(0, ATTACHMENTS_MAX)
        .map((f) => ({
          id: f.id,
          name: f.name,
          mime: f.mime,
          size: f.size,
          url: `/api/attachments/${f.id}/download`,
        })),
    });
  }
  return items;
}
