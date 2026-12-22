// @direct-test-of packages/core/src/stale-owner-sweep.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StaleIssue } from './issues/index.js';

const stale = vi.hoisted(() => ({ items: [] as StaleIssue[] }));
const handOwnerNotice = vi.hoisted(() =>
  vi.fn(async (_n: { key: string; lines: string[]; ask: string }) => true),
);
const emitNotification = vi.hoisted(() => vi.fn(async (_n: { body: string }) => undefined));
const lastDigest = vi.hoisted(() => ({ at: null as Date | null }));

vi.mock('./issues/index.js', () => ({
  STALE_OWNER_HOURS: 24,
  staleIssuesOf: async () => stale.items,
}));
vi.mock('./projects/index.js', () => ({ projectCreatorOf: async () => 'owner-1' }));
vi.mock('./notifications/index.js', () => ({
  emitNotification,
  lastStaleDigestAt: async () => lastDigest.at,
}));
vi.mock('./support/index.js', () => ({ handOwnerNotice }));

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
): StaleIssue => ({
  projectId: project,
  issueId: `id-${n}`,
  key: `ISS-${n}`,
  title: `Title ${n}`,
  status: 'open',
  lastActivityAt: '2026-12-20T08:00:00.000Z',
  hours: 30,
  holder,
  stage: 'owner',
});

beforeEach(() => {
  project = `p${Math.random()}`;
  handOwnerNotice.mockClear();
  emitNotification.mockClear();
  lastDigest.at = null;
});

describe('tellStaleIssues', () => {
  it('posts one digest for a pass over 8 stale issues, each with key and date', async () => {
    stale.items = Array.from({ length: 8 }, (_, i) => item(i + 1));
    await tellStaleIssues();
    expect(handOwnerNotice, `${handOwnerNotice.mock.calls.length} posts`).toHaveBeenCalledTimes(1);
    expect(emitNotification).toHaveBeenCalledTimes(1);
    const { lines } = firstNotice();
    expect(lines).toHaveLength(8);
    expect(lines[7]).toContain('ISS-8');
    expect(lines[7]).toContain('2026-12-20');
  });

  it('posts once for two passes over the same set, and not again for the set minus one within the hour', async () => {
    const t0 = new Date('2026-12-22T10:00:00Z');
    const at = (min: number) => new Date(t0.getTime() + min * 60_000);
    stale.items = [item(1), item(2), item(3)];
    await tellStaleIssues(t0);
    await tellStaleIssues(at(10));
    stale.items = [item(1), item(2)];
    await tellStaleIssues(at(20));
    expect(handOwnerNotice, `${handOwnerNotice.mock.calls.length} posts`).toHaveBeenCalledTimes(1);
  });

  it('hands one digest an hour: an item newly over the bracket inside it opens no second owed check', async () => {
    const t0 = new Date('2026-12-22T10:00:00Z');
    const at = (min: number) => new Date(t0.getTime() + min * 60_000);
    stale.items = [item(1), item(2)];
    await tellStaleIssues(t0);
    stale.items = [item(1), item(2), item(3)];
    await tellStaleIssues(at(5));
    await tellStaleIssues(at(8));
    expect(handOwnerNotice, 'two owed checks inside one hour').toHaveBeenCalledTimes(1);
    await tellStaleIssues(at(65));
    expect(handOwnerNotice).toHaveBeenCalledTimes(2);
    stale.items = [item(1), item(3)];
    await tellStaleIssues(at(80));
    expect(handOwnerNotice).toHaveBeenCalledTimes(2);
    await tellStaleIssues(at(130));
    expect(handOwnerNotice).toHaveBeenCalledTimes(3);
    await tellStaleIssues(at(300));
    expect(handOwnerNotice).toHaveBeenCalledTimes(3);
  });

  it('hands as many item lines as fit the 4000-character finding the agent posts, and names how many more', async () => {
    stale.items = Array.from({ length: 198 }, (_, i) => item(i + 1));
    await tellStaleIssues();
    const { lines, ask } = firstNotice();
    const items = lines.slice(0, -1);
    const more = lines.at(-1) ?? '';
    expect(items.join('\n').length).toBeLessThanOrEqual(3600);
    expect(items.length).toBeGreaterThanOrEqual(40);
    expect(more).toMatch(new RegExp(`^and ${198 - items.length} more: the full list is `));
    expect(ask).toMatch(/every line/i);
    expect(ask).toMatch(/title/i);
    expect(ask).toMatch(/4000/);
  });

  it('never words a build slot or a queue where no declare was refused', async () => {
    stale.items = [item(1), item(2, { kind: 'run', label: 'box-a' })];
    await tellStaleIssues();
    const facts = [...firstNotice().lines, firstBell().body].join('\n');
    expect(facts).not.toMatch(/slot|queue/i);
    expect(firstNotice().ask).toContain('nothing blocks');
  });
});

describe('what a restart and a long list must not lose (ISS-2072)', () => {
  it('points the last line at the full list when the lines do not all fit', async () => {
    stale.items = Array.from({ length: 200 }, (_, i) => item(i + 1));
    await tellStaleIssues();
    const { lines } = firstNotice();
    expect(lines.at(-1)).toMatch(/^and \d+ more: the full list is .*\/issues\/stale$/);
  });

  it('keeps the hour across a restart: a digest recorded 10 minutes ago is not repeated for a smaller set', async () => {
    const now = new Date('2026-12-22T10:00:00Z');
    lastDigest.at = new Date(now.getTime() - 10 * 60_000);
    stale.items = [item(1), item(2)];
    await tellStaleIssues(now);
    expect(handOwnerNotice).not.toHaveBeenCalled();
  });

  it('after a restart still tells at once of an item that crossed 24 h since the last digest', async () => {
    const now = new Date('2026-12-22T10:00:00Z');
    lastDigest.at = new Date('2026-12-21T10:00:00Z');
    stale.items = [{ ...item(1), lastActivityAt: '2026-12-21T12:00:00.000Z' }];
    await tellStaleIssues(now);
    expect(handOwnerNotice).toHaveBeenCalledTimes(1);
  });
});
