import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { fetchMessage } from '../integrations/rocketchat/index.js';
import { scrubUnlessVoiced } from './master-voice.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';

/** How many quoted messages are followed, and how deep a quote of a quote goes. */
const QUOTES_MAX = 5;
const QUOTE_DEPTH = 2;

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
  /** When it was attached (ISO 8601), so a master sees a file that arrived after a member's message. */
  attachedAt: string;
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
