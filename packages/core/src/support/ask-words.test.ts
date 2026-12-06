// @direct-test-of packages/core/src/support/room-read-words.ts
// @direct-test-of packages/core/src/support/wait-reminder-waits.ts
// ISS-1609 c1: an ask waiting on the owner reaches his thread as what he is asked, in plain words the
// agent may repeat. A question whose wording named machinery used to be swapped out whole for the kind
// label ("a question waiting on a person"), so the owner got the link but not the question.
import { describe, expect, it } from 'vitest';
import { ASK_IS_A_CREDENTIAL, askWords, KIND_LABEL } from './room-read-words.js';
import { INTERNAL_WORDS, NAMES_THE_HAND } from './room-voice.js';

const clean = (said: string) => !NAMES_THE_HAND.test(said) && !INTERNAL_WORDS.test(said);

describe('an ask waiting on the owner (ISS-1609)', () => {
  it('passes a plain question through as written', () => {
    expect(askWords('Should the sign-in page keep the old logo?', 'question')).toBe(
      'Should the sign-in page keep the old logo?',
    );
  });

  it('keeps what is asked where the wording names machinery, never the bare kind label', () => {
    for (const asked of [
      'Should the master retry the job that failed on the runner?',
      'The judge failed the criterion on ISS-1234 (commit 9e174d4534ab): ship it anyway?',
      'Can the agent restart the pane so the box picks up the new price list?',
    ]) {
      const said = askWords(asked, 'question');
      expect(said, asked).not.toBe(KIND_LABEL.question);
      expect(said.length, asked).toBeGreaterThan(20);
      expect(clean(said), said).toBe(true);
      expect(said).not.toMatch(/ISS-1234|9e174d4/);
    }
    expect(askWords('Should the master retry the job?', 'question')).toContain('retry');
    expect(askWords('Ship it anyway? ISS-1234 failed', 'question')).toContain('Ship it anyway?');
  });

  it('keeps the plain part of mixed wording and rewrites the machinery part', () => {
    const said = askWords(
      'Keep the discount at 10% or move it to 15%? The runner is idle.',
      'question',
    );
    expect(said).toContain('Keep the discount at 10% or move it to 15%?');
    expect(clean(said)).toBe(true);
  });

  it('withholds an ask that is nothing but a credential, naming why', () => {
    expect(askWords('password: hunter2hunter2', 'question')).toBe(ASK_IS_A_CREDENTIAL);
    expect(askWords('ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'question')).toBe(
      ASK_IS_A_CREDENTIAL,
    );
  });

  it('removes a credential from an ask that is otherwise a question', () => {
    const said = askWords('Which store uses api_key: abcDefGhijKlm for the feed?', 'question');
    expect(said).not.toContain('abcDefGhijKlm');
    expect(said).toContain('Which store uses');
  });
});
