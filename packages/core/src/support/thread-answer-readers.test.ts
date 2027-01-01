// @direct-test-of packages/core/src/support/thread-answer.ts
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// ISS-1647 (L-181): five readers of "was this thread answered" each kept their own copy, so a release
// check's report hid the owner's wait on the room's day and a reply made in another thread left a
// request on the master's owed line. `thread-answer.ts` is the one definition. A reader that tests a
// master's post or the answered-elsewhere record by hand, instead of `answersThread` /
// `closesCarriedNote` / `settlesThread`, disagrees with the rest the first time a report or an
// elsewhere reply reaches it: this test names it.

const HAND_ROLLED = [
  /supportActions\.tool,\s*MASTER_POST\s*\)/,
  /supportActions\.tool,\s*ANSWERED_ELSEWHERE\s*\)/,
  /supportActions\.tool,\s*'master_post'\s*\)/,
  /supportActions\.tool,\s*'answered_elsewhere'\s*\)/,
  /supportActions\.tool,\s*MASTER_SETTLE\s*\)/,
  /supportActions\.tool,\s*'master_settle'\s*\)/,
];

/** Files that read a master post or the elsewhere record for a purpose that is not "answered", and why. */
const NOT_AN_ANSWER_READER: Record<string, string> = {
  'thread-answer.ts': 'the definition itself',
  'late-promise.ts':
    'reads what a post said for a later day it promised (ISS-2042), whatever that post answers',
  'master-context-thread.ts': 'lists the thread lines a master reads as context, answered or not',
  'master-settle.ts':
    'writes a settle, lists a thread’s settles with who and why, and reopens one; what a settle answers is read in thread-answer.ts',
  'master-voice-asked.ts':
    'finds the master post a question went out as, by its chat message id, to record where it was asked (ISS-2282)',
  'master-post-asks.ts':
    'finds an earlier master post by its chat message id to record it as an open question’s ask (ISS-2282 c49)',
  'owner-wait-asked.ts':
    'finds the master post in the owner’s thread a wait’s record cites, as its ask; a cited reply is no ask (ISS-2282 c47)',
  'master-voice-reach.ts':
    'reads whose project a thread is by what the master posts name; it excludes reports itself',
  'owner-ask-summary.ts':
    'counts the posts that took an owner ask and the promises a post closed, for the evening summary',
  'owner-wait-day.ts':
    'finds the master post that raised a day-old owner wait by naming its row (ISS-1603 c6)',
  'reply-coordination.ts': 'counts master posts into rooms users read (a bar), not answers',
  'report-post.ts': 'finds the report a later report updates in place',
  'room-incident-note.ts':
    'says whether the master has posted in an incident’s thread at all (the care fact postedInThread), not whether a request there was answered',
  'room-incident-store.ts':
    'lists what the agent and the members said, to find a question the agent asked twice, not a request it answered',
  'tell-outcome.ts':
    'closes one hand-over to one turn, a narrower window than a thread answer, by design',
};

/** The files of `sources` (name to text) that decide "answered" with their own copy of the definition. */
function handRolledAnswerReaders(sources: Record<string, string>): string[] {
  return Object.entries(sources)
    .filter(([name]) => !(name in NOT_AN_ANSWER_READER))
    .filter(([, text]) => HAND_ROLLED.some((re) => re.test(text)))
    .map(([name]) => name)
    .sort();
}

const dir = dirname(fileURLToPath(import.meta.url));
const sources = Object.fromEntries(
  readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
);

describe('one definition of an answered request (ISS-1647)', () => {
  it('no reader of support/ keeps its own copy of what answers a thread', () => {
    expect(
      handRolledAnswerReaders(sources),
      'read the thread through answersThread / closesCarriedNote / settlesThread (thread-answer.ts), or name the file in NOT_AN_ANSWER_READER with why it is no answer reader',
    ).toEqual([]);
  });

  it('goes red naming a reader that tests a master post by hand, and one that tests the elsewhere record', () => {
    const planted = {
      'room-day.ts':
        "and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, 'master_post'))",
      'dropped.ts': 'eq(supportActions.tool, ANSWERED_ELSEWHERE)',
      'incident.ts': 'eq(supportActions.tool, MASTER_SETTLE)',
      'ok.ts': 'answersThread',
    };
    expect(handRolledAnswerReaders(planted)).toEqual(['dropped.ts', 'incident.ts', 'room-day.ts']);
  });
});
