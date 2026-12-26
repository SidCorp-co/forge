// The thread-level reads behind the master's context door (ISS-1885, REQ-128 BC-8): the thread's first
// message, the messages its lines quote, and the feedback and issues it became with their attached
// files. Read only; each text passes the room's own secret scrub (`master-context.ts` composes them).

import { feedbackKey } from '@forge/contracts/feedback';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { devItemsOfBetaKeys } from '../beta-port/index.js';
import { db } from '../db/client.js';
import { memoizedRead } from '../db/read-memo.js';
import { feedback, feedbackAttachments, feedbackRouteIssues } from '../db/schema-feedback.js';
import { issueAttachments, issues } from '../db/schema-issues.js';
import { projects } from '../db/schema-projects.js';
import { supportActions, supportFeedbackLinks } from '../db/schema-support.js';
import { fetchMessage } from '../integrations/rocketchat/index.js';
import { issueKeysAndTitles } from '../issues/index.js';
import { scrubUnlessVoiced } from './master-voice.js';
import { candidatesOfChatRoom, projectOfKey, threadProjectOf } from './master-voice-reach.js';
import { type RoomRow, roomsOnRid } from './store.js';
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

const fileOf = (projectId: string, fb: number, a: typeof feedbackAttachments.$inferSelect) => ({
  id: a.id,
  name: a.name,
  mime: a.mime,
  size: a.size,
  attachedAt: a.createdAt.toISOString(),
  url: `/api/projects/${projectId}/feedback/${feedbackKey(fb)}/attachments/${a.id}`,
});

/** Whether the project holds an issue of this number. */
async function holdsKey(projectId: string, seq: number): Promise<boolean> {
  const [row] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.issSeq, seq)))
    .limit(1);
  return Boolean(row);
}

/**
 * The feedback and issues of this project the thread's own lines name (`FB-62`, `ISS-118`), newest
 * mention first: a subject the people brought to the thread without a filing recorded from it.
 */
async function namedIn(
  projectId: string,
  rooms: readonly RoomRow[],
  thread: string,
): Promise<{ fb: number[]; iss: number[]; betaFeedback: string[]; betaIssues: string[] }> {
  const [project] = await memoizedRead(`projectPrefixSlug:${projectId}`, () =>
    db
      .select({ prefix: projects.issuePrefix, slug: projects.slug })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1),
  );
  const lines = await db
    .select({ text: sql<string>`${supportActions.input}->>'text'` })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        // the people's lines and the master's own posts (kind `routed`, tool `master_post`)
        or(
          eq(supportActions.kind, 'message_in'),
          and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, 'master_post')),
        ),
        sql`(${supportActions.thread} = ${thread} OR ${supportActions.externalId} = ${thread})`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(200);
  const issueKey = new RegExp(`\\b${project?.prefix ?? 'ISS'}-(\\d{1,6})\\b`, 'g');
  const seqs = (re: RegExp) => [
    ...new Set(lines.flatMap((l) => [...(l.text ?? '').matchAll(re)].map((m) => Number(m[1])))),
  ];
  // a key the beta port paired (`ISS-626` for `FB-62`) names its dev item, and no dev issue of that number
  // a bare key names the reading project's issue only where the room's projects agree it does: one a
  // sibling project of the same chat room also holds, or only a sibling holds, is not this project's
  // (the key resolution the reach choice uses, `master-voice-reach.ts:projectOfKey`)
  const candidates = rooms[0] ? await candidatesOfChatRoom(rooms[0]) : [];
  // a key several projects hold is the thread's own project's where the thread has one (the project of
  // the master who posted last in it) and that project holds it; with no thread project it names no one
  const threadProject =
    candidates.length > 1 && rooms[0]
      ? await threadProjectOf(await roomsOnRid(rooms[0].rid), thread)
      : null;
  const mine: number[] = [];
  for (const n of seqs(issueKey)) {
    if (candidates.length <= 1) {
      mine.push(n);
      continue;
    }
    const owner = await projectOfKey(candidates, project?.prefix ?? 'ISS', n);
    if (owner === projectId) mine.push(n);
    else if (owner === null && threadProject === projectId && (await holdsKey(projectId, n)))
      mine.push(n);
  }
  // no cap: the 200-line read above already bounds what the thread can name
  const named = mine;
  const paired = await devItemsOfBetaKeys(
    project?.slug ?? '',
    named.map((n) => `${project?.prefix ?? 'ISS'}-${n}`),
  );
  const pairedSeqs = new Set(paired.map((p) => Number(p.betaKey.replace(/\D+/g, ''))));
  return {
    fb: seqs(/\bFB-(\d{1,6})\b/g),
    iss: named.filter((n) => !pairedSeqs.has(n)),
    betaFeedback: paired.flatMap((p) => (p.feedbackId ? [p.feedbackId] : [])),
    betaIssues: paired.flatMap((p) => (p.issueId ? [p.issueId] : [])),
  };
}

/**
 * The feedback filed from the thread, the feedback and issues its lines name, and the issues they
 * became, each with the files already attached.
 */
export async function linkedTo(
  projectId: string,
  rooms: readonly RoomRow[],
  thread: string,
): Promise<LinkedItem[]> {
  const links: {
    id: string;
    seq: number;
    title: string;
    issueId: string | null;
    phase: string | null;
  }[] = await db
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
  const mentions = await namedIn(projectId, rooms, thread);
  const filed = new Set(links.map((l) => l.seq));
  const mentioned = mentions.fb.filter((n) => !filed.has(n));
  if (mentioned.length > 0 || mentions.betaFeedback.length > 0) {
    const rows = await db
      .select({
        id: feedback.id,
        seq: feedback.fbSeq,
        title: feedback.title,
        issueId: feedback.issueId,
      })
      .from(feedback)
      .where(
        and(
          eq(feedback.projectId, projectId),
          or(
            mentioned.length > 0 ? inArray(feedback.fbSeq, mentioned) : sql`false`,
            mentions.betaFeedback.length > 0
              ? inArray(feedback.id, mentions.betaFeedback)
              : sql`false`,
          ),
        ),
      );
    for (const r of rows) {
      if (!links.some((l) => l.id === r.id)) links.push({ ...r, phase: null });
    }
  }
  const namedIssues = mentions.iss.length
    ? await db
        .select({ id: issues.id })
        .from(issues)
        .where(and(eq(issues.projectId, projectId), inArray(issues.issSeq, mentions.iss)))
    : [];
  namedIssues.push(...mentions.betaIssues.map((id) => ({ id })));
  if (links.length === 0 && namedIssues.length === 0) return [];
  const fbIds = links.map((l) => l.id);
  const files = fbIds.length
    ? await db
        .select()
        .from(feedbackAttachments)
        .where(inArray(feedbackAttachments.feedbackId, fbIds))
        .orderBy(asc(feedbackAttachments.createdAt))
    : [];
  // one row per attachment: a feedback linked twice (two link rows) must not list its files twice
  const filesOf = (feedbackId: string) => [
    ...new Map(files.filter((f) => f.feedbackId === feedbackId).map((f) => [f.id, f])).values(),
  ];
  const routed = fbIds.length
    ? await db
        .select({
          feedbackId: feedbackRouteIssues.feedbackId,
          issueId: feedbackRouteIssues.issueId,
        })
        .from(feedbackRouteIssues)
        .where(inArray(feedbackRouteIssues.feedbackId, fbIds))
    : [];
  const issueIds = [
    ...new Set([
      ...namedIssues.map((r) => r.id),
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
  const items: LinkedItem[] = [...new Map(links.map((l) => [l.id, l])).values()].map((l) => ({
    key: feedbackKey(l.seq),
    title: l.title,
    kind: 'feedback',
    status: l.phase,
    files: filesOf(l.id)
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
          attachedAt: f.createdAt.toISOString(),
          url: `/api/attachments/${f.id}/download`,
        })),
    });
  }
  return items;
}
