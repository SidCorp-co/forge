// @direct-test-of packages/core/src/support/room-session-watch.ts
import { describe, expect, it } from 'vitest';
import { ASK_EXCERPT_CHARS, askNote } from './room-session-ask-note.js';
import { pilotBindingGaps } from './room-session-config.js';
import {
  ASKS_BEFORE_HUNG,
  askState,
  DOWN_RESTART_GAP_MS,
  type Fault,
  historyFrom,
  inOthersThread,
  type KeepFacts,
  keepDecision,
} from './room-session-watch.js';
import { owesAnswer, waitsOnAnswer } from './turn-retry.js';

// ISS-1678 BC-5: a room session that is down, or leaves a message unanswered past the set minutes,
// is restarted; the owner is told after three failed restarts, once, and Forge then restarts no more.
const now = new Date('2026-12-08T10:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
const down: Fault = { kind: 'down', detail: 'the session is failed' };
const unanswered: Fault = {
  kind: 'unanswered',
  detail: 'a message stood 12 minutes',
  minutes: 12,
  standing: 'x',
};

const facts = (over: Partial<KeepFacts>): KeepFacts => ({
  fault: null,
  unansweredMinutes: 10,
  failedRestarts: 0,
  lastRestartAt: null,
  ownerTold: false,
  restartsStand: false,
  ...over,
});

describe('keeping a room session alive (ISS-1678)', () => {
  it('reads a room with no fault healthy, and ends a count a fault left as recovered', () => {
    expect(keepDecision(facts({}), now)).toBe('healthy');
    expect(keepDecision(facts({ failedRestarts: 2, restartsStand: true }), now)).toBe('recovered');
  });

  it('restarts a session that is down, and one whose message stands unanswered', () => {
    expect(keepDecision(facts({ fault: down }), now)).toBe('restarted');
    expect(keepDecision(facts({ fault: unanswered }), now)).toBe('restarted');
  });

  it('lets a restart already made work: a down session for a minute, an unanswered one for its minutes', () => {
    const justNow = new Date(now.getTime() - DOWN_RESTART_GAP_MS + 1_000);
    expect(
      keepDecision(facts({ fault: down, failedRestarts: 1, lastRestartAt: justNow }), now),
    ).toBe('waiting');
    expect(
      keepDecision(
        facts({ fault: unanswered, failedRestarts: 1, lastRestartAt: minutesAgo(9) }),
        now,
      ),
    ).toBe('waiting');
    expect(
      keepDecision(
        facts({ fault: unanswered, failedRestarts: 1, lastRestartAt: minutesAgo(11) }),
        now,
      ),
    ).toBe('restarted');
  });

  it('tells the owner after the third failed restart, once, and then restarts no more', () => {
    const third = { fault: unanswered, failedRestarts: 3, lastRestartAt: minutesAgo(11) };
    expect(keepDecision(facts({ ...third, failedRestarts: 2 }), now)).toBe('restarted');
    expect(keepDecision(facts(third), now)).toBe('owner-told');
    expect(keepDecision(facts({ ...third, ownerTold: true }), now)).toBe('held');
  });
});

// ISS-1678, epod room 6adf2217: a shared room where a message is put to @jarvis (another agent) and
// Jarvis answers it. The session owes neither; the keeper counted both as unanswered for 24 hours,
// restarted the session every ten minutes and told the owner again after each unrelated reply.
describe('what a room session owes (ISS-1678, the epod case)', () => {
  const at = (m: number) => new Date(now.getTime() - m * 60_000);
  const toJarvis = { addressed: 'nobody', text: '@jarvis can you check the sync?' };
  const jarvisReply = { addressed: 'nobody', text: 'the sync ran at 09:12, all green' };

  it('owes no answer to a message naming another agent, even one the server parsed no mention of', () => {
    // the unfixed waitsOnAnswer read this message as one the session waits on
    expect(waitsOnAnswer({ thread: 't1', input: toJarvis } as never)).toBe(false);
    expect(owesAnswer({ thread: 't1', input: toJarvis } as never, 'every-message')).toBe(false);
    expect(
      owesAnswer(
        { thread: 't1', input: { addressed: 'others', text: '@jarvis hi' } } as never,
        'every-message',
      ),
    ).toBe(false);
    expect(
      owesAnswer(
        { thread: 't1', input: { addressed: 'nobody', context: true, text: 'hi' } } as never,
        'every-message',
      ),
    ).toBe(false);
  });

  it('owes a message to it, and an unaddressed one only where the room answers every message', () => {
    const plain = { addressed: 'nobody', text: 'is the store down?' };
    expect(owesAnswer({ thread: 't1', input: plain } as never, 'every-message')).toBe(true);
    expect(owesAnswer({ thread: 't1', input: plain } as never, 'mentions')).toBe(false);
    expect(
      owesAnswer(
        { thread: 't1', input: { addressed: 'you', text: '@bot status' } } as never,
        'mentions',
      ),
    ).toBe(true);
  });

  it("owes no answer to the other agent's own reply in the thread it was put to", () => {
    const thread = [
      { at: at(40), input: toJarvis },
      { at: at(39), input: jarvisReply },
    ];
    expect(inOthersThread(thread[1] as never, thread, false)).toBe(true);
    // once the session has spoken in the thread it carries on there
    expect(inOthersThread(thread[1] as never, thread, true)).toBe(false);
    // a thread opened to the session is its own
    const own = [
      { at: at(40), input: { addressed: 'you', text: '@bot hi' } },
      { at: at(39), input: jarvisReply },
    ];
    expect(inOthersThread(own[1] as never, own, false)).toBe(false);
  });

  it('tells the owner once for a standing message, whatever unrelated reply or recovery came between', () => {
    const standing = at(120).toISOString();
    const rows = [
      ...[100, 90, 80].map((m) => ({
        tool: 'room_session_restart',
        at: at(m),
        output: { standing },
      })),
      { tool: 'room_session_owner_told', at: at(79), output: { standing } },
    ];
    // an unrelated session reply 60 minutes ago ended the old count; the standing message's does not
    const h = historyFrom(rows, at(60), standing);
    expect(h).toMatchObject({ failedRestarts: 3, ownerTold: true });
    expect(
      keepDecision(
        facts({ fault: { ...unanswered, standing } as Fault, ...h, lastRestartAt: at(11) }),
        now,
      ),
    ).toBe('held');
    // a different standing message is a new episode
    expect(historyFrom(rows, at(60), at(5).toISOString())).toMatchObject({
      failedRestarts: 0,
      ownerTold: false,
    });
  });
});

// ISS-1678 (owner 2026-12-09): ask before you restart. A message that stands is put to the live
// session; one that answers or marks it is healthy; only one that takes no turn is restarted, and the
// owner hears of it once, after the limit.
describe('ask before restart (ISS-1678)', () => {
  const ask: Fault = {
    kind: 'ask',
    detail: 'asked',
    standing: 'x',
    thread: 't1',
    message: 'm1',
    alsoStanding: [],
  };
  const minutes = 10;

  it('asks the session first: a standing message is no restart', () => {
    expect(askState(null, false, minutes, now)).toBe('ask');
    expect(keepDecision(facts({ fault: ask }), now)).toBe('asked');
    // even where restarts were counted before, an ask is the first step for a fresh standing message
    expect(keepDecision(facts({ fault: ask, failedRestarts: 5, ownerTold: true }), now)).toBe(
      'asked',
    );
  });

  it('waits inside the minutes of an ask, whether or not a turn ended in them', () => {
    expect(askState(minutesAgo(3), false, minutes, now)).toBe('waiting');
    expect(askState(minutesAgo(3), true, minutes, now)).toBe('waiting');
  });

  // ISS-1792: a turn that ended after the ask while the message still stands (the keeper's query
  // excludes a reply or a stated silence) answered nothing: the keeper read it `answered` and asked
  // no more, for seven hours
  it('asks again when a turn ended after the ask and the message still stands, up to the limit, then reads the session hung', () => {
    expect(askState(minutesAgo(30), true, minutes, now, 1)).toBe('ask');
    expect(askState(minutesAgo(30), true, minutes, now, ASKS_BEFORE_HUNG - 1)).toBe('ask');
    expect(askState(minutesAgo(30), true, minutes, now, ASKS_BEFORE_HUNG)).toBe('hung');
  });

  it('reads a session that took no turn within its minutes of the ask as hung, restarts it, and tells the owner once after the limit', () => {
    expect(askState(minutesAgo(11), false, minutes, now)).toBe('hung');
    const hung: Fault = { kind: 'unanswered', detail: 'hung', minutes: 40, standing: 'x' };
    expect(keepDecision(facts({ fault: hung }), now)).toBe('restarted');
    const third = { fault: hung, failedRestarts: 3, lastRestartAt: minutesAgo(11) };
    expect(keepDecision(facts(third), now)).toBe('owner-told');
    expect(keepDecision(facts({ ...third, ownerTold: true }), now)).toBe('held');
  });
});

// ISS-1710, ISS-1711 (ISS-1717 criterion 27): a pilot room's bindings are read as saved, so code that
// supports room sessions cannot pass while the deployed binding has none.
describe('a pilot room binds exactly one room session naming its projects', () => {
  const bound = (id: string, roomSession?: unknown) => ({
    id,
    config: roomSession ? { roomSession } : {},
  });

  it('reports a pilot room whose binding carries no roomSession (rule: pilot-room-has-one-session)', () => {
    const gaps = pilotBindingGaps([{ rid: 'FC', bindings: [bound('b1')] }]);
    expect(gaps.map((g) => g.gap)).toEqual(['no_room_session']);
  });

  it('reports more than one, and one that names no project', () => {
    expect(
      pilotBindingGaps([
        {
          rid: 'A',
          bindings: [bound('b1', { projects: ['x'] }), bound('b2', { projects: ['y'] })],
        },
      ]).map((g) => g.gap),
    ).toEqual(['more_than_one_room_session']);
    expect(
      pilotBindingGaps([{ rid: 'B', bindings: [bound('b3', { projects: [] })] }]).map((g) => g.gap),
    ).toEqual(['no_served_projects']);
  });

  it('reports nothing for exactly one session naming its projects', () => {
    expect(pilotBindingGaps([{ rid: 'C', bindings: [bound('b4', { projects: ['x'] })] }])).toEqual(
      [],
    );
  });
});

// ISS-1726 (criterion 1): the ask names the stale message, its writer, its time and a bounded excerpt.
describe('the keeper ask note carries the message it names (rule: ask-carries-the-message)', () => {
  const written = { writer: 'alice', at: new Date('2026-12-09T08:00:00Z'), text: 'x'.repeat(900) };
  it('names the writer, the time and a bounded excerpt', () => {
    const note = askNote({ thread: 't1', message: 'm1', minutes: 10, written });
    expect(note).toContain('written by alice at 2026-12-09T08:00:00.000Z');
    expect(note).toContain('x'.repeat(ASK_EXCERPT_CHARS));
    expect(note).not.toContain('x'.repeat(ASK_EXCERPT_CHARS + 1));
  });
  it('still names the thread where the message is unknown', () => {
    expect(askNote({ thread: 't1', message: null, minutes: 10, written: null })).toContain('t1');
  });
});

// ISS-2014 item 1: one policy decides whether a room's ended session is replaced (`room-session.ts:standingOf`).
// A session ended on a cause its checkout meets again is held, and the keeper must not restart it.
describe('the keeper replaces an ended session by the room-session policy alone (ISS-2014)', () => {
  const held: Fault = { kind: 'down', detail: 'the session is failed', held: true };

  it('holds a session the policy holds, restarting nothing and counting no restart', () => {
    expect(keepDecision(facts({ fault: held }), now)).toBe('held');
    expect(keepDecision(facts({ fault: held, failedRestarts: 3, ownerTold: false }), now)).toBe(
      'held',
    );
  });
});
