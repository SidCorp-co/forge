// support.audit with a `draft` (ISS-1732): the room agent's check of a reply BEFORE it posts it. The
// reply audit reads a reply already posted and the posting note arrives once a turn; this is the call
// the agent makes in its own drafting step, answered as facts and kept nowhere. It names the draft's
// lines against the 3-line shape (`reply-audit/hard-shape.ts`, an operations room's bar), the guide
// `room-reply`'s shape (`reply-shape.ts`), a code left in for a product role (ISS-2040) and the thread's
// one-post-per-fifteen-minutes standing (`post-budget.ts`) and a second numbered ask beside its own unanswered one
// (`master-draft-repeat.ts`, FB-1801). Core refuses nothing here or at the post: shortening, folding, editing the last post or holding is the agent's.

import {
  SUPPORT_ASK_DECISIONS_MAX,
  SUPPORT_POST_BUDGET_MINUTES,
} from '@forge/contracts/support-edit';
import type { SupportDraftCheck } from '@forge/contracts/support-reply-audit';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { webBaseUrl } from '../lib/web-base-url.js';
import { ISSUE_KEY, internalCodesIn } from '../messaging/internal-codes.js';
import { writerRoles } from './channel-read.js';
import { type OpenAsk, secondOpenAskFlag, unansweredAsks } from './master-draft-repeat.js';
import { knownThread, type Outcome, threadUnknown } from './outcome.js';
import { lastPost } from './post-budget.js';
import { longReplyIn } from './reply-audit/hard-shape.js';
import {
  type PicturePost,
  type PictureVoice,
  type ReplayVisual,
  shapeFindingsIn,
} from './reply-shape.js';
import { keyPrefixesFor } from './screen.js';
import type { RoomRow } from './store.js';

type Previous = { at: Date; messageId: string | null; personWroteSince: boolean } | null;

const ENGINEERING: ReadonlySet<string> = new Set(['technical', 'maintenance']);
const TECHNICAL_DETAIL: ReadonlySet<string> = new Set([ISSUE_KEY, 'commit sha', 'uuid']);

export const readsProductTerms = (roles: readonly string[]): boolean =>
  roles.length === 0 || roles.some((r) => !ENGINEERING.has(r));

async function askerRoles(room: RoomRow, thread: string): Promise<readonly string[]> {
  const [last] = await db
    .select({ label: supportActions.actorLabel })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  if (!last?.label) return [];
  return (await writerRoles(room.projectId, room.rid)).get(last.label.toLowerCase()) ?? [];
}

const THREAD_LINES_READ = 100;

/** The agent's own asks in the thread that nobody it asked has answered since. */
async function ownOpenAsks(room: RoomRow, thread: string): Promise<OpenAsk[]> {
  const rows = await db
    .select({
      kind: supportActions.kind,
      actorKind: supportActions.actorKind,
      label: supportActions.actorLabel,
      at: supportActions.createdAt,
      text: sql<string | null>`${supportActions.input}->>'text'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        inArray(supportActions.kind, ['reply', 'message_in']),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(THREAD_LINES_READ);
  const lines = rows.map((r) => ({
    ...r,
    tool: null,
    projectId: room.projectId,
    forProject: null,
  }));
  return unansweredAsks(
    lines.filter((l) => l.kind === 'reply'),
    lines,
  );
}

const minutesAgo = (at: Date, now: Date) =>
  Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));

/** The facts of one draft: pure, so the same reading is planted red in a test. */
export function draftFacts(input: {
  text: string;
  /** An operations room's reply runs at most 3 lines; another room's runs at most 5 (`reply-shape.ts`). */
  operations: boolean;
  previous: Previous;
  now: Date;
  roles: readonly string[];
  keyPrefixes: readonly string[];
  pictures?: readonly ReplayVisual[] | undefined;
  voice?: PictureVoice;
  post?: PicturePost;
  /** The poster's own asks still unanswered in the thread (`master-draft-repeat.ts`). */
  open?: readonly OpenAsk[];
}): SupportDraftCheck {
  const lines = input.text.split('\n').filter((l) => l.trim().length > 0).length;
  const chars = input.text.trim().length;
  const flags: string[] = [];
  const long = input.operations ? longReplyIn(input.text) : null;
  if (long) flags.push(`over the 3-line limit: ${long}`);
  for (const { rule, problem } of shapeFindingsIn(
    input.text,
    input.operations ? Number.MAX_SAFE_INTEGER : undefined,
    input.pictures ?? [],
    input.voice,
    input.post,
  )) {
    flags.push(`off the room-reply shape (${rule}): ${problem}`);
  }
  if (readsProductTerms(input.roles)) {
    const codes = internalCodesIn(input.text, input.keyPrefixes, webBaseUrl())
      .filter((c) => TECHNICAL_DETAIL.has(c.kind))
      .map((c) => `${c.kind === 'uuid' ? 'run or record id' : c.kind} "${c.quote}"`);
    if (codes.length > 0) {
      flags.push(
        `technical detail to a product role: it holds ${codes.join(', ')}; say whether it is live, what they see and when, and put the detail in a comment on the issue`,
      );
    }
  }
  const second = secondOpenAskFlag(input.text, input.open ?? []);
  if (second) flags.push(second);
  const p = input.previous;
  let budget = `no post of yours stands in this thread: a post is within the budget of one per ${SUPPORT_POST_BUDGET_MINUTES} minutes`;
  if (p) {
    const ago = minutesAgo(p.at, input.now);
    if (p.personWroteSince) {
      budget = `your last post was ${ago} min ago and the person has written since: a new post is within the budget`;
    } else if (ago < SUPPORT_POST_BUDGET_MINUTES) {
      budget = `your last post was ${ago} min ago and the person has not written since: this would be over the budget of one post per ${SUPPORT_POST_BUDGET_MINUTES} minutes, it holds for ${SUPPORT_POST_BUDGET_MINUTES - ago} more min`;
      flags.push(
        `over the one-post-per-${SUPPORT_POST_BUDGET_MINUTES}-minutes budget: fold it into your next answer${p.messageId ? `, or where it only corrects your last post edit it (support.edit { message: "${p.messageId}" })` : ''}, or hold it`,
      );
    } else {
      budget = `your last post was ${ago} min ago and the person has not written since: a new post is within the budget`;
    }
  }
  return {
    lines,
    chars,
    flags,
    budget,
    note: `${flags.length === 0 ? 'The draft keeps both limits.' : 'The draft breaks a limit.'} An ask to a person holds at most ${SUPPORT_ASK_DECISIONS_MAX} decisions. Nothing is refused or kept: shorten, fold, edit or hold it, then post.`,
  };
}

export async function draftCheck(
  room: RoomRow,
  input: { thread: string; draft: string; attached?: readonly ReplayVisual[] | undefined },
  now = new Date(),
): Promise<Outcome<SupportDraftCheck>> {
  if (!(await knownThread(room, input.thread))) return threadUnknown(input.thread);
  const previous = await lastPost(room.id, input.thread);
  return {
    ok: true,
    value: draftFacts({
      text: input.draft,
      operations: room.kind === 'operations',
      previous,
      now,
      roles: await askerRoles(room, input.thread),
      keyPrefixes: await keyPrefixesFor(room.projectId),
      pictures: input.attached,
      open: await ownOpenAsks(room, input.thread),
    }),
  };
}
