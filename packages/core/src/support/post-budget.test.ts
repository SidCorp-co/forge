// ISS-1535 (REQ-111; owner 2026-12-03): what a turn is shown of posting, and what the agent is told of a
// post it just made, as facts. Each planted red goes red naming its rule; nothing here refuses a post.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client.js', () => ({ db: {} }));

const { postedFacts, postingNote } = await import('./post-budget.js');

const NOW = new Date('2026-12-03T10:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);

describe('the posting note a turn opens with', () => {
  it('states the budget, the decision limit and the edit option once, with no thread when none was posted in', () => {
    const note = postingNote([], NOW);
    expect(note).toContain('one post per 15 minutes unless the person wrote again');
    expect(note).toContain(
      'one post for each matter in it, and a later word that only corrects it edits that post',
    );
    expect(note).toContain('at most 3 decisions');
    expect(note).toContain('support.edit');
    expect(note).toContain('Nothing is refused');
    expect(note).not.toContain('- thread');
  });

  it('names how long ago each thread was posted in and whether the person wrote since', () => {
    const note = postingNote(
      [
        { thread: 'T1', at: ago(4), personWroteSince: false },
        { thread: 'T2', at: ago(9), personWroteSince: true },
      ],
      NOW,
    );
    expect(note).toContain(
      'thread T1: your last post was 4 min ago and the person has not written since: the budget holds for 11 more min',
    );
    expect(note).toContain(
      'thread T2: your last post was 9 min ago and the person has written since: a new post is within the budget',
    );
  });
});

describe('what the agent is told of the post it just made', () => {
  const previous = (min: number, personWroteSince = false) => ({
    at: ago(min),
    messageId: 'M-prev',
    personWroteSince,
  });

  it('planted red: a second post inside the budget names its rule and the edit that takes what it adds', () => {
    const [fact] = postedFacts({
      previous: previous(3),
      now: NOW,
      decisions: 0,
      correction: false,
    });
    expect(fact).toContain('over the budget of one post per 15 minutes');
    expect(fact).toContain('support.edit { thread, message: "M-prev", text }');
  });

  it('planted red: a correction posted as a new post is told its earlier post stands beside it', () => {
    const facts = postedFacts({ previous: previous(30), now: NOW, decisions: 0, correction: true });
    expect(facts).toHaveLength(1);
    expect(facts[0]).toContain('correct an earlier post');
    expect(facts[0]).toContain('"M-prev"');
  });

  it('planted red: an ask of four decisions is told the limit; three are not', () => {
    const four = postedFacts({ previous: null, now: NOW, decisions: 4, correction: false });
    expect(four[0]).toContain('asks 4 decisions and the limit is 3');
    expect(postedFacts({ previous: null, now: NOW, decisions: 3, correction: false })).toEqual([]);
  });

  it('says nothing of a first post, of a post after the person wrote, or of one past the budget (boundary)', () => {
    expect(postedFacts({ previous: null, now: NOW, decisions: 0, correction: false })).toEqual([]);
    expect(
      postedFacts({ previous: previous(3, true), now: NOW, decisions: 0, correction: false }),
    ).toEqual([]);
    expect(
      postedFacts({ previous: previous(15), now: NOW, decisions: 0, correction: false }),
    ).toEqual([]);
    expect(
      postedFacts({ previous: previous(14), now: NOW, decisions: 0, correction: false }),
    ).toHaveLength(1);
  });
});
