// What a master's draft check reads beside the shape (ISS-2129 criterion 4): the thread the draft posts into

import type {
  SupportDraftAnswered,
  SupportDraftDecided,
} from '@forge/contracts/support-reply-audit';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { TOOL as MASTER_POST_TOOL } from './master-post.js';
import { ASKED_TOOL } from './master-voice-asked.js';
import { mentionedMemberIn, roomOwnerLabel } from './master-voice-asked-person.js';
import { isQuestion } from './reply-shape.js';
import { findRoomDecisions } from './room-decision-search.js';

const SHOWN = 10;
const WORDS = 200;
const clipped = (t: string) => (t.length > WORDS ? `${t.slice(0, WORDS - 1).trimEnd()}…` : t);

export async function answeredInThread(
  rid: string,
  thread: string,
  draft: string,
): Promise<SupportDraftAnswered[]> {
  if (!isQuestion(draft)) return [];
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
  return (theirs.length > 0 ? theirs : after).slice(-SHOWN).map((r) => ({
    messageId: r.id,
    by: r.label?.trim() || null,
    at: r.at.toISOString(),
    text: clipped(String((r.input as { text?: unknown } | null)?.text ?? '')),
  }));
}

export async function decidedAboutDraft(
  actor: { userId: string; projectId: string },
  draft: string,
): Promise<SupportDraftDecided[]> {
  if (!isQuestion(draft)) return [];
  const found = await findRoomDecisions(actor, draft);
  if (!found.ok) return [];
  return found.value.decisions.map(({ item, key, value, by, message }) => ({
    item,
    key,
    value,
    by,
    message,
  }));
}

export function foundNote(
  answered: readonly SupportDraftAnswered[],
  decided: readonly SupportDraftDecided[],
): string {
  const parts: string[] = [];
  if (answered.length > 0) {
    parts.push(
      `This draft asks, and the thread it posts into already holds ${answered.length} message(s) of a person after your first post there (${answered
        .map((a) => `${a.messageId ?? 'no id'} by ${a.by ?? 'a member'} at ${a.at}: "${a.text}"`)
        .join(
          '; ',
        )}). Where one of them answers it, do not ask again: apply it, and record it with POST /api/projects/:id/support/room-decisions so a fresh pass finds it on the issue.`,
    );
  }
  if (decided.length > 0) {
    parts.push(
      `The project already recorded ${decided.length} decision(s) on this subject (${decided
        .map((d) => `${d.item ?? 'a question'} ${d.key} = "${d.value}" by ${d.by}`)
        .join('; ')}): read them before you ask.`,
    );
  }
  return parts.join(' ');
}
