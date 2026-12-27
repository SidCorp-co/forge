import { describe, expect, it } from 'vitest';
import { clientStatusOf, plainText, readsPlain } from './rules.js';

const item = (phase: string, chip: string, route: 'issue' | 'answer' = 'issue') =>
  ({ phase, chip, route: { route, carriers: [], answer: null } }) as Parameters<
    typeof clientStatusOf
  >[0];
const delivery = (kind: string, shipped: object | null = null) =>
  ({ landing: { kind }, shipped }) as unknown as Parameters<typeof clientStatusOf>[1];

describe('a client reads a request in plain statuses', () => {
  it('says received, in progress, ready to test, live, answered or not planned', () => {
    expect(clientStatusOf(item('new', 'new'), null)).toBe('received');
    expect(clientStatusOf(item('planned', 'planned'), delivery('forecast'))).toBe('received');
    expect(clientStatusOf(item('planned', 'running'), delivery('forecast'))).toBe('in_progress');
    const held = {
      phase: 'planned',
      chip: 'planned',
      route: { route: 'issue', answer: null, carriers: [{ key: null, status: 'in_progress' }] },
    };
    expect(clientStatusOf(held as Parameters<typeof clientStatusOf>[0], delivery('paused'))).toBe(
      'in_progress',
    );
    expect(clientStatusOf(item('planned', 'planned'), delivery('landed'))).toBe('testing');
    expect(clientStatusOf(item('planned', 'done'), delivery('landed', { at: 'x' }))).toBe(
      'testing',
    );
    expect(clientStatusOf(item('resolved', 'done'), delivery('landed', { at: 'x' }))).toBe('live');
    expect(clientStatusOf(item('resolved', 'done', 'answer'), null)).toBe('answered');
    expect(clientStatusOf(item('declined', 'declined'), null)).toBe('declined');
  });

  it('drops record keys and commit ids from the words, and no others', () => {
    expect(plainText('Login fails (ISS-9) at 3f9ab12cd again, see REQ-12.')).toBe(
      'Login fails at again, see.',
    );
    expect(plainText('Added a defaced facade 1234567')).toBe('Added a defaced facade 1234567');
  });

  it('keeps a release line that speaks of the technical side out of what is new', () => {
    expect(readsPlain('Agent sessions restart faster')).toBe(false);
    expect(readsPlain('Exports finish on large files')).toBe(true);
  });
});
