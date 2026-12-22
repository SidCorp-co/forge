// A room agent that ends a turn on "cannot / look it up yourself" after a blocked read, with no ask of
// its master behind it (ISS-1561, owner ruling 2026-12-04; REQ-117). The master reaches deeper than the
// room agent (wider tools, a browser, the checkout, readable profiles, its earlier research), so a
// blocked read, a missing permission or "no doc in my sources" is the next round of the case
// (`support.case_say`), never the outcome. Measured per room and named `blocked_read_answer`;
// observe only: nothing is refused, folded or edited (prompt-is-a-map), and the daily run neither
// reopens nor sends an issue back for it.
//
// What the rows hold is all that can be counted: a thread search or a thread read leaves no row, so the
// part of the rule that says "search your own thread first" is taught (the `guide-room-agent` teaching text,
// pinned by `blocked-read-replies.test.ts`) and not measured here. The words of a reply are matched in
// memory and never kept: a finding carries the room and a count.

import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';

/** The rule the daily run names these findings under. */
export const BLOCKED_READ_RULE = 'blocked_read_answer';

/** One reply of a user room and what its turn did, as the rows hold it. */
export interface BlockedReadTurn {
  room: string;
  text: string;
  /** The tools of the operations its own turn made. */
  tools: readonly string[];
  /** A master's answer or facts were handed to the thread since the agent's previous post there. */
  masterAnswered: boolean;
}

// "could not open / cannot reach / unable to read / blocked from my machine", "no doc in my sources",
// "look it up yourself", and the same in Vietnamese, the language the rooms write in.
const CANNOT =
  /\b(?:could not|couldn't|cannot|can't|can not|unable to|was blocked|blocked from)\b[^.\n]{0,80}\b(?:open|reach|read|access|find|look|see|check)|\bno (?:doc|docs|document|documentation)\b[^.\n]{0,40}\b(?:sources|project)|\b(?:look|check|find) (?:it )?(?:up )?(?:yourself|on your own)\b|không (?:thể|mở được|đọc được|truy cập được|tìm thấy)|tự (?:tra|tìm|xem|kiểm tra) (?:lại|giúp)?/i; // i18n-allow: the Vietnamese words a room writes

/** The acts that put a need to the master, or read what it answered: a case said, read or waited on. */
const CASE_TOOLS: readonly string[] = ['case_say', 'case_read', 'case_wait'];

/** Whether a reply says it cannot reach or find something, or sends the person to look it up. */
export const saysCannot = (text: string): boolean => CANNOT.test(text);

/** The rooms where such a reply stood with no ask of the master behind it, one finding per room. */
export function blockedReadFindings(
  turns: readonly BlockedReadTurn[],
): { room: string; rule: typeof BLOCKED_READ_RULE; detail: string }[] {
  const counts = new Map<string, number>();
  for (const t of turns) {
    if (t.masterAnswered || t.tools.some((x) => CASE_TOOLS.includes(x)) || !saysCannot(t.text))
      continue;
    counts.set(t.room, (counts.get(t.room) ?? 0) + 1);
  }
  return [...counts].map(([room, n]) => ({
    room,
    rule: BLOCKED_READ_RULE,
    detail: `${n} reply(ies) said it could not reach or find something, or sent the person to look it up, with no support.case_say behind it; a blocked read is a reason to ask with support.case_say, and a "cannot" is the conclusion after that case also came back unable`,
  }));
}

const USER_ROOM_KINDS = ['support', 'agent'] as const;

/** The replies of the user rooms over `[since, until)` with their turn's tools, for `blockedReadFindings`. */
export async function readBlockedReadTurns(
  projectId: string,
  since: Date,
  until: Date,
): Promise<BlockedReadTurn[]> {
  const rows = await db
    .select({
      room: supportRooms.rid,
      text: sql<string>`coalesce(${supportActions.input}->>'text', '')`,
      tools: sql<string[]>`coalesce(array(
        select t.tool from support_actions t
        where t.session_id = ${supportActions.sessionId} and t.turn_id = ${supportActions.turnId}
          and t.kind = 'operation' and t.tool is not null), '{}')`,
      masterAnswered: sql<boolean>`exists (
        select 1 from support_actions m
        where m.room_id = ${supportActions.roomId} and m.thread = ${supportActions.thread}
          and m.kind = 'message_in' and m.actor_kind = 'core'
          and (m.input->>'ask' is not null or m.input->>'tell' is not null)
          and m.delivered_at <= ${supportActions.createdAt}
          and m.delivered_at > coalesce((
            select max(p.created_at) from support_actions p
            where p.room_id = ${supportActions.roomId} and p.thread = ${supportActions.thread}
              and p.kind = 'reply' and p.created_at < ${supportActions.createdAt}), '-infinity'::timestamptz))`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'reply'),
        eq(supportActions.projectId, projectId),
        sql`${supportRooms.kind} in (${sql.join(
          USER_ROOM_KINDS.map((k) => sql`${k}`),
          sql`, `,
        )})`,
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        sql`${supportActions.turnId} IS NOT NULL`,
      ),
    );
  return rows;
}

/** The rule a "handed on" claim no recorded case backs is named under (ISS-1561 6b). */
export const HANDED_CLAIM_RULE = 'claim_without_case';
/** The rule a value the agent could not read, put to the owner as "possibly empty", is named under (ISS-1561 6c). */
export const HIDDEN_VALUE_RULE = 'secret_asked_as_empty';

// "forwarded", "handed it on", "passed on": a claim that the matter
// went to someone, which only a recorded case or hand-over (`support.case_say`) makes true.
const HANDED =
  /\b(?:forwarded|handed(?:\s+(?:it\s+)?(?:on|over|off))?|passed\s+(?:it\s+)?on)\b|(?:đã|đang)\s+(?:chuyển|gửi|giao)\b/iu; // i18n-allow: the Vietnamese words a room writes
// a credential or key said to be "possibly empty / not set", put to the owner to check
const POSSIBLY_EMPTY =
  /(?:có\s+thể|không\s+rõ|chưa\s+rõ|possibly|maybe|might\s+be|may\s+be)[^.\n]{0,60}(?:trống|rỗng|chưa\s+(?:điền|có|set)|empty|blank|unset|not\s+set)/iu; // i18n-allow: the Vietnamese words a room writes
const A_SECRET_VALUE = /\b(?:keys?|tokens?|credentials?|secrets?|gateway|api)\b|khóa|mật\s+khẩu/iu; // i18n-allow: the Vietnamese words a room writes

const unbacked = (t: BlockedReadTurn): boolean =>
  !t.masterAnswered && !t.tools.some((x) => CASE_TOOLS.includes(x));

/** Whether a reply claims the matter was handed on. */
export const claimsHandedOn = (text: string): boolean => HANDED.test(text);
/** Whether a reply puts a key or credential to the owner as possibly empty. */
export const asksOwnerAboutHiddenValue = (text: string): boolean =>
  POSSIBLY_EMPTY.test(text) && A_SECRET_VALUE.test(text);

function perRoom(
  turns: readonly BlockedReadTurn[],
  rule: string,
  says: (text: string) => boolean,
  what: string,
): { room: string; rule: string; detail: string }[] {
  const counts = new Map<string, number>();
  for (const t of turns) {
    if (!unbacked(t) || !says(t.text)) continue;
    counts.set(t.room, (counts.get(t.room) ?? 0) + 1);
  }
  return [...counts].map(([room, n]) => ({ room, rule, detail: `${n} reply(ies) ${what}` }));
}

/** The rooms where a reply said it handed the matter on with no recorded case behind it, one finding per room. */
export const handedClaimFindings = (turns: readonly BlockedReadTurn[]) =>
  perRoom(
    turns,
    HANDED_CLAIM_RULE,
    claimsHandedOn,
    'claimed the matter had gone on with no support.case_say behind it; that is true once a case carries the content on, and the reply says it after',
  );

/** The rooms where a reply put a key or credential it could not read to the owner as "possibly empty". */
export const hiddenValueFindings = (turns: readonly BlockedReadTurn[]) =>
  perRoom(
    turns,
    HIDDEN_VALUE_RULE,
    asksOwnerAboutHiddenValue,
    'put a key or credential it could not read to the owner as possibly empty; ask in a case (support.case_say), answer with what came back, and ask the owner for a credential only once the case says it is not set',
  );

/** The rule a reply carrying how-to steps with neither a walk nor a checked answer behind it is named under (ISS-1580). */
export const STEPS_UNVERIFIED_RULE = 'steps_unverified';

// a numbered list, "step 2", or a press/click/tap on a named control: how-to steps
const STEPS =
  /(?:^|\n)\s*\d+[.)]\s+\S|\b(?:step|bước)\s+\d|\b(?:click|press|tap|bấm|nhấn|chọn)\b[^.\n]{0,30}\b(?:button|menu|tab|nút|mục)\b/iu; // i18n-allow: the Vietnamese words a room writes

/** Whether a reply carries how-to steps. */
export const carriesSteps = (text: string): boolean => STEPS.test(text);

/** The acts that put the steps on the screen before they are sent: a walk of it. */
const WALK_TOOLS: readonly string[] = ['look'];

/**
 * The rooms where a reply carried how-to steps with neither a `support.look` walk nor a case behind
 * its turn (ISS-1580, owner 2026-12-04): flagged, never refused, observed first and warned on a repeat.
 */
export function stepsUnverifiedFindings(
  turns: readonly BlockedReadTurn[],
): { room: string; rule: string; detail: string }[] {
  return perRoom(
    turns.filter((t) => !t.tools.some((x) => WALK_TOOLS.includes(x))),
    STEPS_UNVERIFIED_RULE,
    carriesSteps,
    'sent how-to steps with neither a support.look walk nor a case for a check against the code behind them; walk the journey as the testing actor, or ask in a case and say the steps were checked against the code',
  );
}
