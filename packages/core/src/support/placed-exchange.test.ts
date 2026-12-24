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

describe('the receiver is taught how to say a message is an exchange (ISS-2207)', () => {
  const body = seededTeaching().get('guide-room-receiver')?.body ?? '';
  it('names the fact point and the closed point, and that delivery follows what it places', () => {
    expect(body).toMatch(/exchange nobody owes/);
    expect(body).toMatch(/kind `fact`/);
    expect(body).toMatch(/never by who wrote it/);
    expect(body).toMatch(/`projects` \(a list\)/);
  });
});
