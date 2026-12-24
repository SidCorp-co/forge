// What a master's draft check reads beside the shape (ISS-2129 criterion 4): the thread the draft posts into

import type {
  SupportDraftAnswered,
  SupportDraftDecided,
} from '@forge/contracts/support-reply-audit';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema-issues.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { reasonedDecisionsOn } from '../issues/record-events/decision-read.js';
import { TOOL as MASTER_POST_TOOL } from './master-post.js';
import { ASKED_TOOL } from './master-voice-asked.js';
import { mentionedMemberIn, roomOwnerLabel } from './master-voice-asked-person.js';
import { asksIn } from './reply-shape.js';
import { findRoomDecisions } from './room-decision-search.js';

export const SHOWN = 5;
const ISSUES_READ = 300;
const WORD = /[\p{L}\p{N}]{4,}/gu;

const wordsOf = (t: string): Set<string> =>
  new Set((t.toLowerCase().match(WORD) ?? []).map((w) => w.normalize('NFC')));

/** A draft that asks of a person is the only one worth showing what the thread or the record already holds. */
export const reasksIn = (draft: string): boolean => asksIn(draft);
const WORDS = 200;
const clipped = (t: string) => (t.length > WORDS ? `${t.slice(0, WORDS - 1).trimEnd()}…` : t);

export async function answeredInThread(
  rid: string,
  thread: string,
  draft: string,
): Promise<SupportDraftAnswered[]> {
  if (!reasksIn(draft)) return [];
  const rows = await db
    .select({
      id: supportActions.externalId,
      roomId: supportActions.roomId,
      kind: supportActions.kind,
      actorKind: supportActions.actorKind,
      tool: supportActions.tool,
      label: supportActions.actorLabel,
      input: supportActions.input,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(and(eq(supportRooms.rid, rid), eq(supportActions.thread, thread)))
    .orderBy(asc(supportActions.createdAt));
  const firstPost = rows.find((r) => r.tool === MASTER_POST_TOOL);
  if (!firstPost) return [];
  const after = rows.filter(
    (r) => r.kind === 'message_in' && r.actorKind === 'member' && r.at > firstPost.at,
  );
  // the whole wait window of the people addressed; where none wrote, whoever did
  const roomId = firstPost.roomId;
  const addressed = new Set(
    (
      await Promise.all([
        mentionedMemberIn(roomId, draft),
        roomOwnerLabel(roomId),
        ...rows
          .filter((r) => r.tool === ASKED_TOOL)
          .map((r) => String((r.input as { to?: unknown } | null)?.to ?? '')),
      ])
    )
      .map((l) => l?.trim().toLowerCase())
      .filter((l): l is string => !!l),
  );
  const theirs = after.filter((r) => addressed.has(r.label?.trim().toLowerCase() ?? ''));
  const pool = theirs.length > 0 ? theirs : after;
  if (pool.length === 0) return [];
  // the answer that matches what the draft asks comes first; the rest is only the messages around it
  const draftWords = wordsOf(draft);
  const overlap = (r: (typeof pool)[number]) =>
    [...wordsOf(String((r.input as { text?: unknown } | null)?.text ?? ''))].filter((w) =>
      draftWords.has(w),
    ).length;
  let best = pool.length - 1;
  let bestScore = 0;
  pool.forEach((r, i) => {
    const score = overlap(r);
    if (score > 0 && score >= bestScore) {
      best = i;
      bestScore = score;
    }
  });
  const around = pool
    .map((r, i) => ({ r, i }))
    .filter(({ i }) => i !== best)
    .sort((a, b) => Math.abs(a.i - best) - Math.abs(b.i - best) || b.i - a.i)
    .slice(0, SHOWN - 1);
  return [{ r: pool[best] as (typeof pool)[number], i: best }, ...around].map(({ r }) => ({
    messageId: r.id,
    by: r.label?.trim() || null,
    at: r.at.toISOString(),
    text: clipped(String((r.input as { text?: unknown } | null)?.text ?? '')),
  }));
}

/** What an owner ruled on an issue (a reasoned decision record), which the room-decision table never holds. */
async function decidedOnIssues(
  projectId: string,
  draft: string,
): Promise<SupportDraftDecided[]> {
  const words = [...wordsOf(draft)];
  if (words.length === 0) return [];
  const recent = await db
    .select({ id: issues.id, n: issues.issSeq, title: issues.title })
    .from(issues)
    .where(eq(issues.projectId, projectId))
    .orderBy(desc(issues.updatedAt))
    .limit(ISSUES_READ);
  const decisions = await reasonedDecisionsOn(recent.map((i) => i.id));
  const need = Math.min(2, words.length);
  return decisions
    .map((d) => {
      const issue = recent.find((i) => i.id === d.issueId);
      const held = wordsOf(`${issue?.title ?? ''} ${d.decision ?? ''} ${d.why}`);
      return { d, issue, matched: words.filter((w) => held.has(w)).length };
    })
    .filter((h) => h.issue && h.matched >= need)
    .sort((a, b) => b.matched - a.matched || b.d.at.getTime() - a.d.at.getTime())
    .slice(0, 3)
    .map(({ d, issue }) => ({
      item: `ISS-${issue?.n}`,
      key: 'decision',
      value: clipped(d.decision ?? d.why),
      by: d.actorType,
      message: null,
    }));
}

export async function decidedAboutDraft(
  actor: { userId: string; projectId: string },
  draft: string,
): Promise<SupportDraftDecided[]> {
  if (!reasksIn(draft)) return [];
  const found = await findRoomDecisions(actor, draft);
  const room = found.ok
    ? found.value.decisions.map(({ item, key, value, by, message }) => ({
        item,
        key,
        value,
        by,
        message,
      }))
    : [];
  return [...room, ...(await decidedOnIssues(actor.projectId, draft))];
}

export const NO_THREAD_NOTE =
  'No `thread` was sent, so no thread was read for an answer a person already gave: send `{ "draft": "…", "rid": "<room>", "thread": "<thread you post into>" }`.';

export function foundNote(
  answered: readonly SupportDraftAnswered[],
  decided: readonly SupportDraftDecided[],
): string {
  const parts: string[] = [];
  if (answered.length > 0) {
    parts.push(
      `The thread this draft posts into holds ${answered.length} message(s) of a person after your first post there${
        answered.length >= SHOWN ? ` (the one that matches the draft first, then the ones around it, ${SHOWN} at most: the latest ${SHOWN} are shown)` : ''
      } (${answered
        .map((a) => `${a.messageId ?? 'no id'} by ${a.by ?? 'a member'} at ${a.at}: "${a.text}"`)
        .join(
          '; ',
        )}). Where the draft asks something and one of them answers it, do not ask again: apply it, and record it with POST /api/projects/:id/support/room-decisions so a fresh pass finds it on the issue. A statement that reports or acknowledges needs none of this.`,
    );
  }
  if (decided.length > 0) {
    parts.push(
      `The project already recorded ${decided.length} decision(s) on this subject (${decided
        .map((d) => `${d.item ?? 'a question'} ${d.key} = "${d.value}" by ${d.by}`)
        .join('; ')}): where the draft asks, read them before you ask.`,
    );
  }
  return parts.join(' ');
}
