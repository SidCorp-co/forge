// The refusals a master's post answers with, each naming the route that serves the need instead
// (ISS-872, ISS-1568): split from `master-post.ts`, which places the post.

import { findBindingWithConnectionById } from '../integrations/index.js';
import type { Postable } from './master-post.js';
import { no, type Outcome } from './outcome.js';
import { heldElsewhere } from './rooms.js';
import { isQuestionThread, questionIdOfThread } from './rules.js';
import type { RoomRow } from './store.js';

export const ridsOf = (ps: readonly Postable[]) => ps.map((p) => p.room.rid).join(', ');

/**
 * Why a master's post carries no file (ISS-1568, owner 2026-12-04): the room hears one voice, so a
 * file reaches a room only through its agent, handed over with the facts (`master-tell.ts`).
 */
export function noFileRefusal(): Outcome<never> {
  return no(
    'SUPPORT_MASTER_POST_FILE',
    '/attachments',
    "this room is spoken in by its agent, so a master carries no file into it itself: name the Forge uploads in `attachments` of master-tells (`POST /api/projects/:id/support/master-tells { thread, facts, attachments }`), and the room's agent posts them in the thread. In a room its master voices (its binding carries `masterVoice`) there is no agent and master-tells is closed: master-posts takes `attachments` itself, naming a `rid` of such a room. Nothing was posted.",
  );
}

/** Why a room the users read takes no top-level post, and where one goes instead (ISS-872). */
export function usersRoomRefusal(
  users: readonly Postable[],
  team: readonly Postable[],
): Outcome<never> {
  const where = team.length
    ? `post naming no thread goes in a room the team reads (${ridsOf(team)}), which takes it in its report thread`
    : "post for the team needs a room only it reads: an operations room (a support room is never the team's, whatever its `readers` says)";
  return no(
    'SUPPORT_MASTER_POST_USERS_ROOM',
    '/rid',
    `${ridsOf(users)} ${users.length > 1 ? 'are' : 'is'} read by the product's users, so a master never posts there: hand its bot the facts with master-tells, naming the thread; a ${where}. Nothing was posted.`,
  );
}

/** Why a master's post in a thread of a room the users read is refused, and the route that serves it instead. */
export function usersThreadRefusal(rid: string, thread: string): Outcome<never> {
  return no(
    'SUPPORT_MASTER_POST_USERS_ROOM',
    '/thread',
    `${rid} is read by the product's users, so a master never posts there, in thread ${thread} or any other, whatever the words or files: hand the room's bot the facts with master-tells (\`thread\`, \`facts\`), and the bot tells the person in its own words. Nothing was posted.`,
  );
}

/**
 * Why a master's words in a room the team reads are refused unless they are a named report (ISS-1568,
 * owner 2026-12-04): no logic exists in which a master answers in a room directly; its facts go to the
 * room's agent, which is the one voice. A report (the release it checked, the day's review) answers
 * nobody, so it is the one post a master still makes itself.
 */
export function notAReportRefusal(rid: string): Outcome<never> {
  return no(
    'SUPPORT_MASTER_POST_NOT_A_REPORT',
    '/report',
    `a master answers no one in ${rid} in its own words: hand the room's bot the facts with master-tells (\`thread\`, \`facts\`), and the bot tells the person, in one post, in its own voice. Only a report, which answers nobody (a release check, the daily review), is posted by a master, and it names itself: \`report\` (for example "release 0.310.0"). Nothing was posted.`,
  );
}

/**
 * Why a master's post in a thread a member wrote in is refused, a report included (ISS-1568, owner
 * 2026-12-04): a report only names a record, it never ties the words to it, so it cannot open a
 * person's thread to the master's own words. Master-posts takes a team-only thread.
 */
export function memberThreadRefusal(rid: string, thread: string): Outcome<never> {
  return no(
    'SUPPORT_MASTER_POST_MEMBER_THREAD',
    '/thread',
    `a member wrote in thread ${thread} of ${rid}, so a master answers there in no words of its own, whatever \`report\` it names: hand the room's bot the facts with master-tells (\`thread\`, \`facts\`), and the bot tells the person in one post, in its own voice. master-posts takes only a team-only thread, one no member wrote in (a report's own thread). Nothing was posted.`,
  );
}

/** A post into a parked question's thread: it is no chat thread, so the refusal names the doors that answer it. */
export function questionThreadRefusal(thread: string): Outcome<never> {
  return no(
    'SUPPORT_REFUSED',
    '/thread',
    `${thread} is the note Forge opened to hand a parked question to the room's agent, not a chat thread, so nothing is posted in it. Answer the question itself with POST /api/questions/<id>/answer (the id is the one in the thread's name), or hand the room's agent the facts to say with POST /api/projects/:id/support/master-tells { thread: "${thread}", facts }; a need of the owner goes by POST /api/projects/:id/support/technical-needs. Nothing was posted.`,
  );
}

export function questionWayOn(thread: string): string {
  if (!isQuestionThread(thread)) return '';
  const id = questionIdOfThread(thread);
  const at = id ? `POST /api/questions/${id}/answer` : 'POST /api/questions/<id>/answer';
  return ` A question thread is a parked question's note, not a chat thread: answer the question itself with ${at} { round, optionId | text, note } (round is the round standing; "note" says why you answer it, which an agent's answer of a question asked of a person requires, QUESTION_AGENT_REASON_REQUIRED; the id is the one in the thread's name; GET /api/questions?projectId=<id>&status=open lists the open ones).`;
}

const WHERE_BOUND = 'Project settings → Integrations → Rocket.Chat';

/** Why a room the project held once takes no post now. */
export async function whyUnbound(room: RoomRow): Promise<string> {
  const pair = await findBindingWithConnectionById(room.bindingId);
  const why = !pair
    ? 'the binding that named it is gone'
    : !pair.binding.active
      ? `its binding ${room.bindingId} is switched off`
      : !pair.connection.active
        ? `its Rocket.Chat connection ${pair.connection.id} is switched off`
        : `its binding ${room.bindingId} no longer names it`;
  return (await heldElsewhere(room.rid, room))
    ? `${why}, and another project's binding answers that group now, so a post there is that project's master's`
    : `${why}; a project admin switches the binding on, or names the room in it again, in ${WHERE_BOUND}`;
}
