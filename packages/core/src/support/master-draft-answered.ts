// What a master's draft check reads beside the shape (ISS-2129 criterion 4): the thread the draft posts into
// and the project's recorded decisions. In the epod case the owner answered once at 16:59Z and the
// master voiced the same ask at 18:07, 18:24 and 20:12Z, each pass having passed the check, because the
// check read only the draft. Both reads are findings the master reads and weighs: core refuses nothing here.

import type {
  SupportDraftAnswered,
  SupportDraftDecided,
} from '@forge/contracts/support-reply-audit';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { TOOL as MASTER_POST_TOOL } from './master-post.js';
import { isQuestion } from './reply-shape.js';
import { findRoomDecisions } from './room-decision-search.js';

const SHOWN = 3;
const WORDS = 200;
const clipped = (t: string) => (t.length > WORDS ? `${t.slice(0, WORDS - 1).trimEnd()}…` : t);

/**
 * The messages a person wrote in `thread` after the master first posted there: what the addressed person
 * already said in the thread the draft goes into. Empty where the draft asks nothing (it re-asks nothing)
 * or the master never posted there.
 */
export async function answeredInThread(
  rid: string,
  thread: string,
  draft: string,
): Promise<SupportDraftAnswered[]> {
  if (!isQuestion(draft)) return [];
  const rows = await db
    .select({
      id: supportActions.externalId,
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
  return rows
    .filter((r) => r.kind === 'message_in' && r.actorKind === 'member' && r.at > firstPost.at)
    .slice(-SHOWN)
    .map((r) => ({
      messageId: r.id,
      by: r.label?.trim() || null,
      at: r.at.toISOString(),
      text: clipped(String((r.input as { text?: unknown } | null)?.text ?? '')),
    }));
}

/** The decisions of the project that share the draft's subject, with the item each is recorded on. */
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

/** The sentence the check's note carries for what it found; empty where it found nothing. */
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
