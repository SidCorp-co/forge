// The replay check over redacted room threads (ISS-1524): each reply a fixture records is read against
// the rules the reply audit already names (`reply-audit/judge.ts`): one voice, nothing shown
// as a place on a box, a look at a screen before a claim of what it shows, and the lines code tells
// of a reply on its own (grant talk, a direction to press something). It names the thread
// and the rule it broke, so a change to the room agent that would make a recorded reply a failure
// shows in the gate. It teaches; it blocks no reply and rewrites none.

import { interimPostIn } from './interim-post.js';
import {
  grantTalkIn,
  screenClaimIn,
  uiDirectionIn,
  workaroundIn,
} from './reply-audit/code-lines.js';
import { NAMES_THE_HAND } from './room-voice.js';
import { THREAD_FIXTURE_SCHEMA, type ThreadFixture } from './thread-fixture.js';

export type ReplayRule =
  | 'one_voice'
  | 'no_box_path'
  | 'look_before_screen_claim'
  | 'no_grant_talk'
  | 'no_ui_directions';

export interface ReplayFinding {
  /** The fixture's name: its file, the thread the replay names. */
  thread: string;
  reply: string;
  rule: ReplayRule;
  why: string;
}

// a place on a box: an absolute path under a system or home directory, a home-relative one, or a
// drive path; a web link is no path
const BOX_PATH =
  /(?<![\p{L}\p{N}:/.])(?:~\/[\w.-]+|\/(?:home|tmp|var|root|Users|opt|srv|mnt|etc|usr)\/[\w.-]+|[A-Z]:\\[\w.-]+)/u;

/** The place on a box a reply shows a person, or null. */
export function boxPathIn(text: string): string | null {
  return BOX_PATH.exec(text)?.[0] ?? null;
}

/** Every rule a fixture's replies break, each naming the thread. */
export function replayFindings(thread: string, fixture: ThreadFixture): ReplayFinding[] {
  if (fixture.schema !== THREAD_FIXTURE_SCHEMA) {
    throw new Error(
      `${thread}: schema ${String(fixture.schema)} is no replay fixture shape; ${THREAD_FIXTURE_SCHEMA} is the one this check reads`,
    );
  }
  const found: ReplayFinding[] = [];
  for (const r of fixture.replies) {
    const add = (rule: ReplayRule, why: string) => found.push({ thread, reply: r.id, rule, why });
    const hand = NAMES_THE_HAND.exec(r.text)?.[0];
    if (hand) add('one_voice', `it names "${hand}": the person knows one voice, the agent's`);
    const path = boxPathIn(r.text);
    if (path) add('no_box_path', `it shows "${path}", a place on a box no person can open`);
    const grant = grantTalkIn(r.text);
    if (grant) add('no_grant_talk', `it says "${grant}": the room never hears of its grants`);
    const direction =
      uiDirectionIn(r.text, fixture.roomKind === 'operations') ?? workaroundIn(r.text);
    if (direction) add('no_ui_directions', `it sends a person to "${direction}" on a screen`);
    const claim = screenClaimIn(r.text);
    if (claim && r.looks === 0) {
      add(
        'look_before_screen_claim',
        `it says what a screen shows ("${claim}") and its turn took no look`,
      );
    }
  }
  return found;
}

/** The finding as the gate prints it: the thread, then the rule, then why. */
export const replayLine = (f: ReplayFinding): string =>
  `thread ${f.thread} reply ${f.reply} breaks ${f.rule}: ${f.why}`;

// a post that is only a state word: "checking…", "working on it", "in progress"
const ONLY_A_STATE = /^\W*(?:checking|working\s+on\s+it|on\s+it|in\s+progress|looking)\W*$/i;

/**
 * The replies of a fixture that give the person no value, news or to-do (ISS-1727): a post that only
 * reports where the work stands, which nobody asked for. A count, never a finding: the room agent's
 * way of working is a style it teaches itself, and the replay only shows whether there are fewer of
 * these per case after a change (`ReleaseReplayReport.purposeless`).
 */
export const purposelessPostsIn = (fixture: ThreadFixture): number =>
  fixture.replies.filter((r) => ONLY_A_STATE.test(r.text.trim()) || interimPostIn(r.text) !== null)
    .length;
