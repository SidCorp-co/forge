import { describe, expect, it } from 'vitest';
import { HEARD_LISTED_MAX, roomAsksLine } from './owed-room-asks.js';
import type { RoomAskOwed } from './ports.js';

const heard = (n: number): RoomAskOwed[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    rid: 'r1',
    thread: `t${i}`,
    question: `question ${i}`,
    sinceMs: (i + 1) * 60_000,
    heard: { author: 'bob', messageId: `x${i}`, edit: false },
  }));

describe('the owed line of messages heard in a voiced room', () => {
  it('names the newest and counts the rest, so a backlog is no giant line', () => {
    const line = roomAsksLine(heard(159));
    expect(line).toContain('159 messages');
    expect(line).toContain(`and ${159 - HEARD_LISTED_MAX} older ones`);
    expect(line).toContain('m0 in thread');
    expect(line).not.toContain('m99 in thread');
    expect(line.length).toBeLessThan(10_000);
  });

  it('bounds the asks, the due promises and the answered-by-another lists the same way, naming the count and how to read the rest (ISS-2207 c6)', () => {
    const many = (n: number, extra: Partial<RoomAskOwed>): RoomAskOwed[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `x${i}`,
        rid: 'r1',
        thread: `t${i}`,
        question: `question ${i}`,
        sinceMs: (i + 1) * 3_600_000,
        ...extra,
      }));
    const asks = roomAsksLine(many(300, {}));
    expect(asks).toContain('300 facts directly');
    expect(asks).not.toContain('x299 in thread');
    expect(asks).toContain(`and ${300 - HEARD_LISTED_MAX} more`);
    const promises = roomAsksLine(many(300, { promise: true }));
    expect(promises).toContain('you promised 300 things');
    expect(promises).not.toContain('x299 in thread');
    expect(promises).toContain(`and ${300 - HEARD_LISTED_MAX} more`);
    const answered = roomAsksLine(
      many(300, {
        heard: { author: 'a', messageId: 'm', edit: false, answeredBy: { project: 'P', at: 'T' } },
      }),
    );
    expect(answered).not.toContain('x299 in thread');
    expect(answered).toContain(`and ${300 - HEARD_LISTED_MAX} more`);
    for (const line of [asks, promises, answered]) expect(line.length).toBeLessThan(10_000);
  });

  it('reads 333 owed as groups by thread and age, each with its count (ISS-2207 c9)', () => {
    const threads = ['ta', 'tb', 'tc'];
    const owed: RoomAskOwed[] = Array.from({ length: 333 }, (_, i) => ({
      id: `m${i}`,
      rid: 'r1',
      thread: threads[i % 3] as string,
      question: `question ${i}`,
      sinceMs: (i + 1) * 60_000,
      heard: { author: 'bob', messageId: `x${i}`, edit: false },
    }));
    const line = roomAsksLine(owed);
    const rest = 333 - HEARD_LISTED_MAX;
    expect(line).toContain(`and ${rest} older ones, by thread and age: 3 threads:`);
    expect(line).toMatch(/thread ta of room r1: 10\d, oldest \d+ h/);
    expect(line).toMatch(/thread tb of room r1: 10\d, oldest/);
    expect(line).toMatch(/thread tc of room r1: 10\d, oldest/);
  });

  it('teaches the draft check with its thread, the call a pass opens on (ISS-2129 c4)', () => {
    expect(roomAsksLine(heard(2))).toContain(
      'master-draft-checks -X POST -d \'{"draft":"…","rid":"<room>","thread":"<thread>"}\'',
    );
  });

  it('lists all of a short backlog', () => {
    const line = roomAsksLine(heard(3));
    expect(line).not.toContain('older');
    expect(line).toContain('m2 in thread');
  });

  it('names a due promise with how to close it, and counts it no room ask (ISS-1885)', () => {
    const line = roomAsksLine([
      {
        id: 'p1',
        rid: 'r1',
        thread: 't1',
        question: 'ask the mismatches',
        sinceMs: 5 * 3_600_000,
        promise: true,
      },
    ]);
    expect(line).toContain('you promised 1 thing');
    expect(line).toContain('p1 in thread t1 of room r1, 5 h past its time: "ask the mismatches"');
    expect(line).toContain('"closes":"<id>"');
    expect(line).not.toContain('asks you');
  });
});

describe('the status and the overdue wait in the owed line (ISS-1885, BC-6, BC-11)', () => {
  const one = (sinceMs: number, extra: Record<string, true> = {}): RoomAskOwed[] => [
    {
      id: 'm1',
      rid: 'r1',
      thread: 't1',
      question: 'it is on production already',
      sinceMs,
      heard: { author: 'tuyen', messageId: 'x', edit: false, ...extra },
    },
  ];
  it('says no status line is shown yet and teaches a promise-carrying status post, once the mark passed', () => {
    const line = roomAsksLine(one(11 * 60_000, { statusDue: true }));
    expect(line).toContain('NO STATUS LINE YET');
    expect(line).toContain('post one line there first');
    expect(line).not.toContain('(OVERDUE, past');
  });
  it('says a wait past 2 hours is overdue, that Forge never drops it, and where a blocker goes', () => {
    const line = roomAsksLine(one(3 * 3_600_000, { statusDue: true, overdue: true }));
    expect(line).toContain('OVERDUE');
    expect(line).toContain('never drops a waiting message');
  });
  it('adds nothing for a young wait, and names a core fact as one to tell in the master own words', () => {
    expect(roomAsksLine(one(3 * 60_000))).not.toContain('STATUS');
    expect(roomAsksLine(one(60_000, { core: true }))).toContain('tell them in your own words');
  });
  it('an ask to a person still open is listed as waiting on them, and a summary of what is owed names it (SidCRM 2026-12-21)', () => {
    // the only thing owed: ISS-133's "1a 2a" put to tungdd 4 h ago, nobody answered
    const line = roomAsksLine([
      {
        id: 'm1',
        rid: 'r1',
        thread: 't1',
        question: '1a 2a',
        sinceMs: 5 * 3_600_000,
        heard: {
          author: 'tungdd',
          messageId: 'x1',
          edit: false,
          asked: {
            at: '2026-12-21T10:25:00Z',
            sinceMs: 4 * 3_600_000,
            noAnswer: true,
            messageId: 'q1',
          },
        },
      },
    ]);
    expect(line).toContain('ALREADY ASKED 4 h ago, no answer');
    expect(line).toContain('waiting on tungdd');
    expect(line).toMatch(/still owed/);
    expect(line).toMatch(/never (tell|say)[^.]*nothing (is waiting|waits) on them/);
    expect(line).toMatch(/summary of what is owed/);
    // the teaching is one sentence, not a twin of the one that keeps the ask from being re-posted
    expect(line.match(/ALREADY ASKED is/g) ?? []).toHaveLength(1);
  });
});

describe('the tree and the attachments in the pushed text (ISS-2041, ISS-2081)', () => {
  const pushed = (post: Record<string, unknown>, treeDoor?: string): RoomAskOwed[] => [
    {
      id: 'm1',
      rid: 'r1',
      thread: 't1',
      question: 'q',
      sinceMs: 60_000,
      heard: {
        author: 'bob',
        messageId: 'x',
        edit: false,
        pushed: {
          posts: [{ by: 'member', at: '2026-12-23T00:00:00Z', text: 'hello', ...post }],
          linked: [],
          decisions: [],
          ...(treeDoor ? { treeDoor } : {}),
        },
      },
    },
  ];
  it('names the conversation, the message, the placement state and the place door', () => {
    const line = roomAsksLine(
      pushed(
        { tree: { conversation: 'conv-1', message: 'msg-1', placed: false } },
        'place it with POST /api/conversations/<tree.conversation>/tree/place',
      ),
    );
    expect(line).toContain('[tree: conversation conv-1, message msg-1, NOT PLACED yet]');
    expect(line).toContain('POST /api/conversations/<tree.conversation>/tree/place');
    expect(
      roomAsksLine(pushed({ tree: { conversation: 'c', message: 'm', placed: true } })),
    ).toContain('m, placed]');
  });
  it('says plainly that pictures or files past the per-message cap were not recorded', () => {
    const line = roomAsksLine(pushed({ imagesOmitted: 2, filesOmitted: 1 }));
    expect(line).toContain('2 more pictures past the 4 a message records were not recorded');
    expect(line).toContain('1 more file past the 4 a message records was not recorded');
    expect(line).not.toContain('no door fetches');
  });
  it('names each file a member posted with the read that saves it whole (ISS-2288 c123)', () => {
    const files = [
      { n: 1, name: 'mockup-37.html', mime: 'text/html', size: 5120 },
      { n: 2, name: 'clip.mov', mime: 'video/quicktime' },
    ];
    const line = roomAsksLine(pushed({ message: 'M1', files }));
    expect(line).toContain(
      'mockup-37.html (text/html, 5120 bytes, n=1); clip.mov (video/quicktime, n=2)',
    );
    expect(line).toContain(
      "forge-runner api 'projects/<projectId>/support/master-posts/threads/t1/files?rid=r1&message=M1&n=<n>' > <path>",
    );
    expect(line).toContain('past the 60000000 bytes Forge keeps for a room document');
  });
  it('says when the thread was read, never "as recorded now" of an older reading (ISS-2283 c107)', () => {
    const at = '2026-12-27T08:53:04.000Z';
    const line = roomAsksLine(
      pushed({}).map((o) => ({
        ...o,
        heard: {
          author: 'bob',
          messageId: 'x',
          edit: false,
          pushed: { posts: [], linked: [], decisions: [], readAt: at },
        },
      })),
    );
    expect(line).toContain(`Context handed with thread t1 of room r1, as read at ${at}:`);
    expect(roomAsksLine(pushed({}))).not.toContain('as recorded now');
  });
});

describe('what the owed line teaches about settling and claiming (judge 14, ISS-2193 c7, ISS-2227 c3)', () => {
  it('says a post with no `answers` settles none', () => {
    const line = roomAsksLine(heard(1));
    expect(line).toContain('with no `answers` it settles none');
    expect(line).not.toContain('posted before it');
  });

  it('says who else claimed a message placed on another project in this one’s thread, and not that it was placed on this one', () => {
    const [one] = heard(1);
    const line = roomAsksLine([
      {
        ...(one as RoomAskOwed),
        heard: {
          author: 'owner',
          messageId: 'x',
          edit: false,
          basis: 'placed',
          claimedBy: ['forge'],
        },
      },
    ]);
    expect(line).toContain('forge also claimed it');
    expect(line).not.toContain("placed it on your project's point");
  });
});

describe('ISS-2288 (FB-1526): a check notice is never sent to an item-only channel handoff', () => {
  it('names the handoff for a member message the clarifier holds, and not for a check notice', () => {
    const owed = (thread: string): RoomAskOwed[] => [
      {
        id: 'n1',
        rid: 'r1',
        thread,
        question: 'Owner notice for getcontent',
        sinceMs: 60_000,
        heard: { author: null, messageId: null, edit: false, basis: 'clarifier', core: true },
      },
    ];
    expect(roomAsksLine(owed('t-member'))).toContain('channel handoff');
    const notice = roomAsksLine(owed('check:stale-issues-getcontent:0bd7bff6b9e5'));
    expect(notice).not.toContain('handoff');
    expect(notice).toContain('master-settles');
  });
});
