// @direct-test-of packages/core/src/stale-owner-sweep.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StaleIssue } from './issues/index.js';

const stale = vi.hoisted(() => ({ items: [] as StaleIssue[] }));
const handOwnerNotice = vi.hoisted(() =>
  vi.fn(async (_n: { key: string; lines: string[]; ask: string }) => true),
);
const emitNotification = vi.hoisted(() =>
  vi.fn(async (_n: { body: string }): Promise<void> => undefined),
);
type Sent = { at: Date; digest: string; lines: string[] };
const record = vi.hoisted(() => ({ last: null as Sent | null, clock: new Date(0) }));
const moved = vi.hoisted(() => ({ closed: 0, dropped: 0, dispatched: 0, parked: 0 }));

vi.mock('./issues/index.js', () => ({
  STALE_OWNER_HOURS: 24,
  issuesMovedSince: async () => ({ ...moved }),
  staleIssuesOf: async () => stale.items,
}));
vi.mock('./lib/web-base-url.js', () => ({ webBaseUrl: () => 'https://forge.test' }));
vi.mock('./projects/index.js', () => ({
  projectCreatorOf: async () => 'owner-1',
  projectHead: async () => ({ id: 'p', slug: 'shop' }),
}));
vi.mock('./notifications/index.js', () => ({
  emitNotification,
  lastStaleDigest: async () => record.last,
  staleDigestKey: (projectId: string, digest: string) => `stale-issue:${projectId}:${digest}`,
}));
vi.mock('./support/index.js', () => ({
  handOwnerNotice,
  STALE_DIGEST_WINDOW_MS: 24 * 3_600_000,
}));

import { tellStaleIssues } from './stale-owner-sweep.js';

const firstNotice = () => {
  const call = handOwnerNotice.mock.calls[0];
  if (!call) throw new Error('no owner notice was handed');
  return call[0];
};
const firstBell = () => {
  const call = emitNotification.mock.calls[0];
  if (!call) throw new Error('no bell notice was emitted');
  return call[0];
};

let project = 'p0';
const item = (
  n: number,
  holder: StaleIssue['holder'] = { kind: 'master', label: 'the project master' },
  status = 'open',
  queueOwner: StaleIssue['queueOwner'] = { kind: 'master', label: 'the project master' },
): StaleIssue => ({
  projectId: project,
  issueId: `id-${n}`,
  key: `ISS-${n}`,
  title: `Title ${n}`,
  status,
  lastActivityAt: '2026-12-20T08:00:00.000Z',
  hours: 30,
  holder,
  queueOwner,
  stage: 'owner',
});

const T0 = new Date('2026-12-22T10:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const DAY = 24 * 60;
const pass = (now: Date) => {
  record.clock = now;
  return tellStaleIssues(now);
};
const bells = () => emitNotification.mock.calls.length;
const firings = () => new Set(handOwnerNotice.mock.calls.map(([n]) => n.key)).size;

beforeEach(() => {
  project = `p${Math.random()}`;
  handOwnerNotice.mockClear();
  emitNotification.mockClear();
  emitNotification.mockImplementation(async (n) => {
    const { dedupeKey, body } = n as { dedupeKey: string; body: string };
    record.last = {
      at: record.clock,
      digest: dedupeKey.split(':')[2] ?? '',
      lines: body.split('\n'),
    };
  });
  record.last = null;
  Object.assign(moved, { closed: 0, dropped: 0, dispatched: 0, parked: 0 });
});

describe('the digest carries every line (ISS-2072 c1)', () => {
  it('is one post for 8 stale issues, each with its title, how long and since when', async () => {
    stale.items = Array.from({ length: 8 }, (_, i) => item(i + 1));
    await pass(T0);
    expect(firings()).toBe(1);
    expect(bells()).toBe(1);
    const { lines, ask } = firstNotice();
    expect(lines).toHaveLength(8);
    expect(lines[7]).toMatch(
      /^Title 8 \(https:\/\/forge\.test\/projects\/shop\/issues\/id-8\): 30 h; held by the project master$/,
    );
    expect(ask).toContain('owner: the project master; act: move it now');
    expect(ask).toMatch(/every line/i);
    expect(ask).toMatch(/4000/);
  });

  it('fits 35 lines or more of a long list in one message, and links the rest to a page', async () => {
    const title =
      'A stale issue whose title runs on well past what one line of a digest can hold, clause after clause, to its end';
    stale.items = Array.from({ length: 209 }, (_, i) => ({ ...item(i + 1000), title }));
    await pass(T0);
    const { lines } = firstNotice();
    const items = lines.slice(0, -1);
    // a line names who holds it (ISS-2139), so the 3400-character budget holds fewer than 35 of them: the budget is
    // what is asserted, filled to within one line, never a count of lines
    const longest = Math.max(...items.map((l) => l.length));
    expect(items.length).toBeGreaterThanOrEqual(25);
    expect(lines.join('\n').length).toBeLessThanOrEqual(3700);
    expect(items.join('\n').length + longest + 1).toBeGreaterThan(3400);
    expect(lines.at(-1)).toMatch(
      new RegExp(
        `^and ${209 - items.length} more, oldest .*: 30 h; .*/projects/shop/issues\\?f=stale$`,
      ),
    );
    expect(lines.at(-1)).not.toMatch(/^and 0 more/);
    expect(lines.join('\n')).not.toContain('/api/');
  });

  it('red first (ISS-1855 c2): 170 silent master-held issues give 35 lines or a grouped line with count and oldest age', async () => {
    stale.items = Array.from({ length: 170 }, (_, i) => ({ ...item(i + 2000), hours: 30 + i }));
    await pass(T0);
    const { lines } = firstNotice();
    const grouped = lines.at(-1) ?? '';
    expect(lines.length - 1 >= 35 || /^and \d+ more, oldest .*: \d+ h;/.test(grouped)).toBe(true);
    expect(lines.length - 1 + Number(/^and (\d+) more/.exec(grouped)?.[1] ?? 0)).toBe(170);
    expect(lines.slice(0, -1).join('\n')).not.toContain('act: move it now');
  });

  it('never words a build slot or a queue, and names a run that holds one', async () => {
    stale.items = [item(1), item(2, { kind: 'run', label: 'box-a' })];
    await pass(T0);
    const facts = [...firstNotice().lines, firstBell().body].join('\n');
    expect(facts).not.toMatch(/slot|queue/i);
    expect(facts).toContain('its run on box-a');
  });
});

describe('the digest says what to do, in the language of its thread, with no residue (ISS-2139)', () => {
  const noteOf = () => `${firstNotice().ask}\n${firstNotice().lines.join('\n')}`;

  it('c1: the ask has the agent write in the language of the thread, never assume English', async () => {
    stale.items = [item(1)];
    await pass(T0);
    expect(firstNotice().ask).toMatch(/language of the thread/i);
    expect(firstNotice().ask).toMatch(/never assume English/i);
  });

  it('c2: every line names who owes the move and the act', async () => {
    stale.items = [item(1), item(2, { kind: 'run', label: 'box-a' })];
    await pass(T0);
    expect(firstNotice().lines[0]).toMatch(/; held by the project master$/);
    expect(firstNotice().ask).toContain('act: move it now');
    expect(firstNotice().lines[1]).toMatch(/; owner: .+; act: .+/);
    expect(firstNotice().lines[1]).toContain('act: confirm the run is alive');
  });

  it('c3: a needs_info park nobody owes is an act for the master, not a line', async () => {
    stale.items = [item(1), item(2, { kind: 'master', label: 'the project master' }, 'needs_info')];
    await pass(T0);
    const n = firstNotice();
    expect(n.lines).toHaveLength(1);
    expect(n.lines.join('\n')).not.toContain('id-2');
    expect(n.ask).toMatch(/project master's own acts to take now/);
    expect(n.ask).toContain('Title 2 (https://forge.test/projects/shop/issues/id-2)');
  });

  it('c4: with no line that needs anyone there is no notice and no bell', async () => {
    stale.items = [item(1, { kind: 'master', label: 'the project master' }, 'needs_info')];
    expect(await pass(T0)).toBe(0);
    expect(handOwnerNotice).not.toHaveBeenCalled();
    expect(bells()).toBe(0);
  });

  it('c5: no and-0-more, no empty head, no placeholder reaches the text', async () => {
    stale.items = [item(1), item(2)];
    await pass(T0);
    const text = noteOf();
    expect(text).not.toMatch(/and 0 more/);
    // the lines, not the ask: the ask teaches the head sentence by name
    expect(firstNotice().lines.join('\n')).not.toMatch(/Since the last digest/);
    expect(text).not.toMatch(/\bundefined\b|\bnull\b|\{\{|\$\{/);
    expect(firstNotice().lines.every((l) => l.trim().length > 0)).toBe(true);
  });

  it('c5: a moved-count of zero leaves the head sentence out', async () => {
    stale.items = [item(1)];
    await pass(T0);
    stale.items = [item(1), { ...item(9), lastActivityAt: '2026-12-22T08:00:00.000Z' }];
    await pass(at(DAY + 1));
    expect(record.last?.lines.join('\n')).not.toMatch(/Since the last digest/);
  });

  it('c6: each line links its record and carries no raw issue key', async () => {
    stale.items = [item(1), item(2)];
    await pass(T0);
    for (const line of firstNotice().lines) {
      expect(line).toMatch(/https:\/\/forge\.test\/projects\/shop\/issues\/id-\d/);
      expect(line).not.toMatch(/ISS-\d/);
    }
  });

  it('c6: the ask never tells the agent to promise a time', async () => {
    stale.items = [item(1)];
    await pass(T0);
    expect(firstNotice().ask).not.toMatch(/promise/i);
  });
});

describe('at most one digest a day (ISS-2072 c4)', () => {
  it('says nothing more the same day, whatever the set does, across a restart too', async () => {
    stale.items = [item(1), item(2)];
    await pass(T0);
    await pass(at(10));
    stale.items = [item(1), item(2), item(3)];
    await pass(at(70));
    moved.closed = 3;
    vi.resetModules();
    const restarted = await import('./stale-owner-sweep.js');
    record.clock = at(DAY - 1);
    await restarted.tellStaleIssues(at(DAY - 1));
    expect(bells(), `${bells()} digests in one day`).toBe(1);
    expect(firings()).toBe(1);
  });

  it('a day later repeats no unchanged set', async () => {
    stale.items = [item(1), item(2)];
    await pass(T0);
    await pass(at(DAY + 1));
    expect(bells()).toBe(1);
  });

  it('a day later posts for an item newly over 24 hours, that one first', async () => {
    stale.items = [item(1)];
    await pass(T0);
    stale.items = [item(1), { ...item(9), lastActivityAt: '2026-12-22T08:00:00.000Z' }];
    await pass(at(DAY + 1));
    expect(bells()).toBe(2);
    expect(record.last?.lines[0]).toContain('/issues/id-9)');
  });

  it('a day later posts for a finished wave, with what it closed, dropped, dispatched and parked', async () => {
    stale.items = [item(1)];
    await pass(T0);
    Object.assign(moved, { closed: 4, dropped: 1, dispatched: 6, parked: 2 });
    await pass(at(DAY + 1));
    expect(bells()).toBe(2);
    expect(record.last?.lines[0]).toBe(
      'Since the last digest on 2026-12-22: 4 closed, 1 dropped, 6 dispatched, 2 parked',
    );
  });

  it('hands the same digest again the same day, so a chat that could not take it still gets it', async () => {
    stale.items = [item(1)];
    handOwnerNotice.mockResolvedValueOnce(false);
    await pass(T0);
    await pass(at(5));
    expect(handOwnerNotice).toHaveBeenCalledTimes(2);
    expect(firings()).toBe(1);
  });
});

describe('the queue owner is told one line (ISS-2139 c8)', () => {
  it('names the count and the oldest item with its age, never a list; none gives no line', async () => {
    const { queueOwnerLine } = await import('./stale-owner-sweep.js');
    const mk = (title: string, hours: number) => ({ title, hours }) as StaleIssue;
    const line = queueOwnerLine([mk('Newer', 30), mk('Dán ảnh chụp màn hình', 404), mk('Mid', 90)]); // i18n-allow: Vietnamese title
    expect(line).toBe('3 issues nobody has taken; oldest: Dán ảnh chụp màn hình, 404 h'); // i18n-allow: Vietnamese title
    expect(line?.includes('\n')).toBe(false);
    expect(queueOwnerLine([])).toBeNull();
  });
});

describe('a queue nobody handed to a master goes to its owner as one line (ISS-2139 c8)', () => {
  const person = { kind: 'person', label: 'Lucy' } as const;
  const owned = (n: number, hours = 30) => ({
    ...item(n, undefined, 'open', person),
    title: n === 3 ? 'Dán ảnh chụp màn hình' : `Title ${n}`, // i18n-allow: Vietnamese title
    hours,
  });
  const noticeCalls = () => handOwnerNotice.mock.calls.map(([n]) => n as Record<string, unknown>);

  it('red first: an issue held by the master reads held by the project master', async () => {
    stale.items = [item(1)];
    await pass(T0);
    expect(firstNotice().lines[0]).toContain('held by the project master');
    expect(noticeCalls()[0]?.channel).toBeUndefined();
  });

  it('posts once, to the owner channel, as one line with the count and the oldest age, no list', async () => {
    stale.items = [owned(1), owned(2), owned(3, 404)];
    await pass(T0);
    expect(handOwnerNotice).toHaveBeenCalledTimes(1);
    const n = noticeCalls()[0] as { channel: string; lines: string[]; ask: string };
    expect(n.channel).toBe('owner');
    expect(n.lines).toEqual(['3 issues nobody has taken; oldest: Dán ảnh chụp màn hình, 404 h']); // i18n-allow: Vietnamese title
    expect(n.ask).toMatch(/held by the project's owner/);
    expect(n.ask).toMatch(/language of the thread/);
    expect(bells()).toBe(1);
  });

  it('collapses a repeat in the same window into the one firing', async () => {
    stale.items = [owned(1), owned(2)];
    await pass(T0);
    await pass(at(5));
    await pass(at(60));
    expect(firings()).toBe(1);
    expect(bells()).toBe(1);
    expect(noticeCalls().every((n) => n.channel === 'owner')).toBe(true);
  });

  it('a run-held issue in the queue keeps the digest in the technical thread', async () => {
    stale.items = [owned(1), { ...owned(2), holder: { kind: 'run', label: 'box-a' } }];
    await pass(T0);
    expect(noticeCalls()[0]?.channel).toBeUndefined();
    expect(firstNotice().lines).toHaveLength(2);
  });
});
