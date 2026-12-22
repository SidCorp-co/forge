// @direct-test-of packages/core/src/stale-owner-sweep.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StaleIssue } from './issues/index.js';

const stale = vi.hoisted(() => ({ items: [] as StaleIssue[] }));
const handOwnerNotice = vi.hoisted(() =>
  vi.fn(async (_n: { key: string; lines: string[] }) => true),
);
const emitNotification = vi.hoisted(() => vi.fn(async (_n: { body: string }) => undefined));

vi.mock('./issues/index.js', () => ({
  STALE_OWNER_HOURS: 24,
  staleIssuesOf: async () => stale.items,
}));
vi.mock('./projects/index.js', () => ({ projectCreatorOf: async () => 'owner-1' }));
vi.mock('./notifications/index.js', () => ({ emitNotification }));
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

const item = (
  n: number,
  holder: StaleIssue['holder'] = { kind: 'master', label: 'the project master' },
): StaleIssue => ({
  projectId: 'p1',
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
  handOwnerNotice.mockClear();
  emitNotification.mockClear();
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

  it('keeps the digest key for the same stretches and changes it when the set changes', async () => {
    stale.items = [item(1), item(2)];
    await tellStaleIssues();
    await tellStaleIssues();
    stale.items = [item(1), item(2), item(3)];
    await tellStaleIssues();
    const keys = handOwnerNotice.mock.calls.map((c) => c[0].key);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('never words a build slot or a queue where no declare was refused', async () => {
    stale.items = [item(1), item(2, { kind: 'run', label: 'box-a' })];
    await tellStaleIssues();
    const facts = [...firstNotice().lines, firstBell().body].join('\n');
    expect(facts).not.toMatch(/slot|queue/i);
    expect(facts).toContain('nothing blocks it');
  });
});
