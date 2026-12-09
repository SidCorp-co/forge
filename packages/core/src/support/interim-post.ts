// No unasked interim post in a users' room (ISS-1565, owner ruling 2026-12-04; ISS-1727: a chase is
// answered at once in one line of what is known, read by the judge, never by a phrase): a person's message gets a
// reaction, the case is worked to the end with the master (ask,
// wait, finish), and then ONE reply carries the outcome. A post that only reports where the work
// stands ("not done yet", "not checked yet", "waiting on the team", "will report back") is refused
// at the door by name, in a room the product's users read only: a team room and the technical
// channel are no users' room, and a master's post never goes to one (`screen.ts`). The one thing a
// midway post may do is ask a fact only the person holds, ONCE: one question, and none asked already
// in the thread since the person last wrote. A status beside a question is still a status, whether set apart by a full stop or joined to it by a comma or semicolon. The future-promise half is the reply screen's `no-empty-promise` rule
// (`messaging/text-rules.ts`), whose words this adds the status forms to, never replaces.

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { readersOf } from './grants.js';
import { no, type Outcome } from './outcome.js';
import { type JudgeModel, judgeChaseAnswer, judgeInterimPost } from './semantic-judge.js';
import { insertAction, type RoomRow } from './store.js';

/** A letter boundary: `\b` is ASCII-only, and Vietnamese words end in letters it does not know. */
const START = '(?<![\\p{L}\\p{N}_])';

/** The forms a post reporting only where the work stands takes, in English and Vietnamese. */
const INTERIM: readonly RegExp[] = [
  // "not done yet", "has not been checked yet", "not yet finished"
  /\b(?:not|isn['’]t|aren['’]t|hasn['’]t|haven['’]t|wasn['’]t)\s+(?:been\s+)?(?:done|finished|ready|complete[d]?|fixed|deployed|checked|verified|confirmed|resolved|started)\s+yet\b/i,
  /\bnot\s+yet\s+(?:done|finished|ready|complete[d]?|fixed|deployed|checked|verified|confirmed|resolved|started)\b/i,
  // "still working on it", "still checking", "it is in progress"
  /\bstill\s+(?:working|checking|investigating|looking|waiting|in\s+progress|being\s+(?:checked|worked|looked))/i,
  /\b(?:is|are|it['’]s|currently)\s+in\s+progress\b/i,
  // "waiting on the team", "waiting for the dev": never "waiting for your answer"
  /\bwaiting\s+(?:on|for)\s+(?!you\b|your\b)/i,
  // "will report back", "will let you know", "I'll update you", "keep you posted"
  /\b(?:will|I['’]ll|we['’]ll)\s+(?:report|update\s+you|let\s+you\s+know|keep\s+you\s+(?:posted|updated)|follow\s+up|notify\s+you)\b/i,
  // Vietnamese: "not done", "not checked yet", "no result yet"
  new RegExp(
    `${START}chưa\\s+(?:xong|làm\\s+xong|hoàn\\s+(?:thành|tất)|có\\s+kết\\s+quả|kiểm\\s+tra\\s+xong|kịp\\s+kiểm\\s+tra)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese "not done yet" being policed
    'iu',
  ),
  // Vietnamese: waiting on a team, or "we are handling it", "the team is checking"
  new RegExp(
    `${START}đang\\s+(?:chờ|đợi)\\s+(?:team|bên|đội|dev|bộ\\s+phận|phía|anh|chị)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese "waiting on a team" being policed
    'iu',
  ),
  new RegExp(
    `${START}(?:mình|em|tôi|team|bên\\s+mình|chúng\\s+tôi)\\s+đang\\s+(?:xử\\s+lý|kiểm\\s+tra|làm|theo\\s+dõi|tìm\\s+hiểu)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese "we are on it" being policed
    'iu',
  ),
  // Vietnamese: "will report back", "will update", "will notify"
  new RegExp(
    `${START}sẽ\\s+(?:báo(?:\\s+(?:lại|cáo))?|cập\\s+nhật|thông\\s+báo|phản\\s+hồi)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese "will report back" being policed
    'iu',
  ),
];

/** A holding phrase: it asks the person to wait, which is a status however it is punctuated. */
const HOLDING: readonly RegExp[] = [
  /\b(?:wait|hold\s+on)\s+(?:a\s+|for\s+a\s+)?(?:bit|moment|while|little|second|minute)\b/i,
  /\bbear\s+with\s+(?:me|us)\b/i,
  new RegExp(
    `${START}(?:đợi|chờ)\\s+(?:em|mình|tôi|bên\\s+mình)\\s+(?:chút|một\\s+chút|xíu|tí)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese "wait a bit" being policed
    'iu',
  ),
];

/** The sentences of a post, each with its closing mark: a question ends in a question mark. */
const sentencesOf = (text: string): string[] => text.match(/[^.!?？\n]+[.!?？]*/gu) ?? [];
const isQuestion = (sentence: string) => /[?？]\s*$/u.test(sentence.trim());
const formIn = (text: string): string | null => {
  for (const form of INTERIM) {
    const found = form.exec(text);
    if (found) return found[0].trim();
  }
  return null;
};

/**
 * The words of the first interim status a post carries, or null where it carries none. A question
 * does not make a status an ask: a post whose statements report where the work stands is interim
 * whatever it asks beside them ("not done yet, I will report back. Is that ok?"). The one exception is
 * a question that is itself the fact only the reader holds, asked ONCE: a single question, and none
 * asked already in this thread since the person last wrote (`askedSince`).
 */
export function interimPostIn(text: string, askedSince = 0): string | null {
  const sentences = sentencesOf(text);
  const statements = sentences.filter((x) => !isQuestion(x)).join(' ');
  const questions = sentences.filter(isQuestion);
  const stated = formIn(statements);
  if (stated) return stated;
  for (const hold of HOLDING) {
    const found = hold.exec(text);
    if (found) return found[0].trim();
  }
  // a status joined to its question by a comma, semicolon or colon is a status, not what is asked
  for (const question of questions) {
    const cut = Math.max(...[',', ';', ':', '，'].map((c) => question.lastIndexOf(c)));
    const leading = cut > 0 ? formIn(question.slice(0, cut)) : null;
    if (leading) return leading;
  }
  const asked = formIn(questions.join(' '));
  if (asked && (questions.length > 1 || askedSince > 0)) return asked;
  return null;
}

/** How many of its own posts in a thread already asked a question since the person last wrote there. */
export async function questionsAskedSince(roomId: string, thread: string): Promise<number> {
  const rows = await db
    .select({ kind: supportActions.kind, input: supportActions.input })
    .from(supportActions)
    .where(and(eq(supportActions.roomId, roomId), eq(supportActions.thread, thread)))
    .orderBy(desc(supportActions.createdAt), desc(supportActions.id))
    .limit(40);
  let asked = 0;
  for (const row of rows) {
    if (row.kind === 'message_in') break;
    const text = (row.input as { text?: unknown } | null)?.text;
    if (row.kind === 'reply' && typeof text === 'string' && /[?？]/u.test(text)) asked += 1;
  }
  return asked;
}

/**
 * The person's latest message of a thread when the room has not answered it yet, else null: the ask a
 * post is read against (ISS-1727), so an honest line of what is known, sent to a chase, is no interim post.
 */
export async function unansweredMessageIn(roomId: string, thread: string): Promise<string | null> {
  const rows = await db
    .select({ kind: supportActions.kind, input: supportActions.input })
    .from(supportActions)
    .where(and(eq(supportActions.roomId, roomId), eq(supportActions.thread, thread)))
    .orderBy(desc(supportActions.createdAt), desc(supportActions.id))
    .limit(40);
  for (const row of rows) {
    if (row.kind === 'reply') return null;
    const text = (row.input as { text?: unknown } | null)?.text;
    if (row.kind === 'message_in' && typeof text === 'string' && text.trim()) return text;
  }
  return null;
}

/**
 * What a post DOES, read by the model that already judges meaning here (`semantic-judge.ts`): the words
 * of the reading's reason where the post reports no result and holds no need, null otherwise. The word
 * forms above are only the cheap first line; a post is refused by this behaviour in whatever wording it
 * comes. An unavailable or unreadable judge posts nothing wrong: the post goes, and the miss is logged
 * by name (a post held for a model that is down would silence the room).
 */
export async function interimByJudge(text: string, model?: JudgeModel): Promise<string | null> {
  let read: Awaited<ReturnType<typeof judgeInterimPost>>;
  try {
    read = await judgeInterimPost(text, model);
  } catch (error) {
    read = { ok: false, why: error instanceof Error ? error.message : String(error) };
  }
  if (!read.ok) {
    logger.warn({ why: read.why }, 'support: interim post not read by the judge, post let through');
    return null;
  }
  return read.interim ? read.reason || 'reports no result and no need' : null;
}

/**
 * Null where the post may go; otherwise the refusal, recorded on the thread with nothing posted,
 * naming the words and the four ways on. Only a room session's `reply` into a room the product's
 * users read is read: a team room, the technical channel and every other act are not.
 */
export async function interimPostRefusal(
  room: RoomRow,
  conversationId: string | null,
  thread: string,
  text: string,
  tool: string,
  model?: JudgeModel,
): Promise<Outcome<never> | null> {
  if (tool !== 'reply') return null;
  if ((await readersOf(room)) !== 'users') return null;
  const asked = await questionsAskedSince(room.id, thread);
  const quote = interimPostIn(text, asked) ?? (await interimByJudge(text, model));
  if (!quote) return null;
  // a chase answered by one line of what is known is a value, not a status (ISS-1727)
  const chase = await unansweredMessageIn(room.id, thread);
  if (chase && (await judgeChaseAnswer(text, chase, model))) return null;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread,
    kind: 'refused',
    actorKind: 'session',
    tool,
    input: { text },
    output: { code: 'SUPPORT_INTERIM_POST', quote },
  });
  return no(
    'SUPPORT_INTERIM_POST',
    '/text',
    `nothing was posted: the post only says where the work stands ("${quote}"), and a person in a users' room hears ONE reply, the outcome. Acknowledge their message with a reaction (support.react); work the need to the end in a case (support.case_say, then support.case_wait); then post the one outcome here. The posts before it are a question for a fact only they hold, asked once, and, where they chase, one line of what is known or what they must do.`,
  );
}
