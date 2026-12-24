// @direct-test-of packages/core/src/support/placed-exchange.ts
// @direct-test-of packages/core/drizzle/migrations/0802_a_message_is_owed_only_where_the_receiver_placed_it_as_a_wait_and_the_carried_backlog_is_retracted.sql
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { isExchange } from './placed-exchange.js';

const p = (kind: string, state = 'open') => ({ kind, state });

describe('a message is an exchange only where every point it was placed on asks nothing (ISS-2207)', () => {
  it('facts and closed or dropped points are an exchange', () => {
    expect(isExchange([p('fact')])).toBe(true);
    expect(isExchange([p('wait', 'closed'), p('question', 'dropped')])).toBe(true);
  });
  it('one open point that is not a fact makes it a wait; no placement at all is not an exchange', () => {
    expect(isExchange([p('fact'), p('question', 'waiting')])).toBe(false);
    expect(isExchange([p('decision', 'decided')])).toBe(false);
    expect(isExchange([])).toBe(false);
  });
});

describe('a fact placed before the v6 teaching asks something (ISS-2207)', () => {
  const before = new Date('2026-12-23T22:20:00Z');
  const after = new Date('2026-12-25T01:00:00Z');
  it('is no exchange before it, and is one after; a closed point is one either way', () => {
    expect(isExchange([{ kind: 'fact', state: 'open', placedAt: before }])).toBe(false);
    expect(isExchange([{ kind: 'fact', state: 'open', placedAt: after }])).toBe(true);
    expect(isExchange([{ kind: 'wait', state: 'closed', placedAt: before }])).toBe(true);
  });
});

describe('the receiver is taught how to say a message is an exchange (ISS-2207)', () => {
  const body = seededTeaching().get('guide-room-receiver')?.body ?? '';
  it('names the fact point and the closed point, and that delivery follows what it places', () => {
    expect(body).toMatch(/exchange nobody owes/);
    expect(body).toMatch(/kind `fact`/);
    expect(body).toMatch(/never by who wrote it/);
    expect(body).toMatch(/`projects` \(a list\)/);
  });
});
