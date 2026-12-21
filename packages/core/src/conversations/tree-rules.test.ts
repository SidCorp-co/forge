// @direct-test-of packages/core/src/conversations/tree-rules.ts
// ISS-2040 (REQ-143 BC-7, BC-8): archive v1's three-part rule and the precedent match, pure.
import { TREE_ARCHIVE_IDLE_MS } from '@forge/contracts/conversation-tree';
import { describe, expect, it } from 'vitest';
import { isArchived, precedentMatchOf, precedentRank, subjectCovers } from './tree-rules.js';

const now = new Date('2026-12-22T00:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);

describe('isArchived: ended, marked and idle one interval, every part', () => {
  const base = {
    state: 'closed',
    archiveMarkedAt: ago(1000),
    lastTouchedAt: ago(TREE_ARCHIVE_IDLE_MS),
  };
  it('holds exactly at the interval, and not a moment before', () => {
    expect(isArchived(base, now)).toBe(true);
    expect(isArchived({ ...base, lastTouchedAt: ago(TREE_ARCHIVE_IDLE_MS - 1) }, now)).toBe(false);
  });
  it('needs the marker', () => {
    expect(isArchived({ ...base, archiveMarkedAt: null }, now)).toBe(false);
  });
  it('is never true of a point still in play, whatever its marker and idle time', () => {
    for (const state of ['open', 'waiting', 'decided']) {
      expect(
        isArchived({ ...base, state, lastTouchedAt: ago(TREE_ARCHIVE_IDLE_MS * 10) }, now),
      ).toBe(false);
    }
    expect(isArchived({ ...base, state: 'dropped' }, now)).toBe(true);
  });
});

describe('precedentMatchOf', () => {
  const layout = {
    kind: 'Layout approval',
    kindKey: 'layout approval',
    subject: 'Checkout layout for the autumn sale',
    decidedByKey: 'user:a',
  };
  it('matches by kind however it is spelled, and ranks kind over subject over person', () => {
    expect(precedentMatchOf(layout, { kind: 'layout  Approval.' })).toEqual(['kind']);
    const all = precedentMatchOf(layout, {
      kind: 'layout approval',
      subject: 'checkout layout winter sale',
      personKey: 'user:a',
    });
    expect(all).toEqual(['kind', 'subject', 'person']);
    expect(precedentRank(['kind'])).toBeGreaterThan(precedentRank(['subject', 'person']));
    expect(precedentRank(['subject'])).toBeGreaterThan(precedentRank(['person']));
  });
  it('lets the person only rank a lookup that names a kind or subject, and find by person when alone', () => {
    expect(precedentMatchOf(layout, { kind: 'refund', personKey: 'user:a' })).toEqual([]);
    expect(precedentMatchOf(layout, { personKey: 'user:a' })).toEqual(['person']);
    expect(precedentMatchOf(layout, { personKey: 'user:b' })).toEqual([]);
  });
  it('covers a subject only where half of the case’s words are the decision’s', () => {
    expect(subjectCovers(layout, 'layout for the winter sale')).toBe(true);
    expect(subjectCovers(layout, 'refund policy for late deliveries')).toBe(false);
    expect(subjectCovers(layout, 'a b')).toBe(false);
  });
});
