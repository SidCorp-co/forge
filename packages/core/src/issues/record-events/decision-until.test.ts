// ISS-607: a decision's `until` names a date only where it is an ISO 8601 date or a date-time with
// its zone; any other text is a condition, ended only by a date it names. `Date.parse` reads the sentences below as
// dates, which is the guess this reader refuses to make.

import { describe, expect, it } from 'vitest';
import { ISSUE_REST_CARDS } from '../cards.js';
import { decisionUntilWarnings, readDecisionUntil } from './decision-until.js';

const NOW = new Date('2026-10-23T05:00:00.000Z');

describe('readDecisionUntil', () => {
  it.each([
    ['2026-11-01', '2026-11-01T00:00:00.000Z'],
    ['2026-11-01T09:00Z', '2026-11-01T09:00:00.000Z'],
    ['2026-11-01T09:00:30.5Z', '2026-11-01T09:00:30.500Z'],
    ['2026-11-01T09:00+07:00', '2026-11-01T02:00:00.000Z'],
    ['  2024-02-29  ', '2024-02-29T00:00:00.000Z'],
  ])('reads %s as a date', (text, iso) => {
    expect(readDecisionUntil(text)).toEqual({ kind: 'date', at: new Date(iso) });
  });

  it.each([
    'the orchestrator declares production for 0.1.0',
    'the owner admits or drops ISS-304',
    'ISS-137 lands',
    'Nov 1 2026',
    '1 November 2026',
    '2026-11-01T09:00',
    '2026-11-01 09:00Z',
    '2026-02-30',
    '2025-02-29',
    '2026-11-01T24:00Z',
    '2026-13-01',
    '20261101',
  ])('reads %s as a condition, never a guessed date', (text) => {
    expect(readDecisionUntil(text)).toEqual({ kind: 'condition', text: text.trim() });
  });
});

describe('decisionUntilWarnings', () => {
  const decision = (until?: string) => [
    { key: 'decision', value: 'waits' },
    { key: 'why', value: 'production is not declared' },
    ...(until === undefined ? [] : [{ key: 'until', value: until }]),
  ];

  it('names a condition read from prose, quoting it', () => {
    const [warning, ...rest] = decisionUntilWarnings(
      'decision',
      decision('the owner admits or drops ISS-304'),
      NOW,
    );
    expect(rest).toEqual([]);
    expect(warning).toMatch(/^DECISION_UNTIL_CONDITION: /u);
    expect(warning).toContain('`the owner admits or drops ISS-304`');
  });

  it('names the date a condition lapses on, where it names one (ISS-2096 c34)', () => {
    const [warning] = decisionUntilWarnings(
      'decision',
      decision('ISS-1885 is landed and live, or 2026-12-24, whichever comes first'),
      NOW,
    );
    expect(warning).toContain('lapses on 2026-12-24T00:00:00.000Z, the latest date it names');
  });

  it('names a date already passed', () => {
    expect(decisionUntilWarnings('decision', decision('2026-10-23T04:59Z'), NOW)).toEqual([
      expect.stringMatching(/^DECISION_UNTIL_PASSED: until 2026-10-23T04:59:00.000Z /u),
    ]);
  });

  it('says nothing of a date still to come, no until, or another kind of record', () => {
    expect(decisionUntilWarnings('decision', decision('2026-10-23T05:01Z'), NOW)).toEqual([]);
    expect(decisionUntilWarnings('decision', decision(), NOW)).toEqual([]);
    expect(decisionUntilWarnings('decision', decision('  '), NOW)).toEqual([]);
    expect(decisionUntilWarnings('routed', decision('some day'), NOW)).toEqual([]);
  });
});

describe('ISS-1434: an `until` on an issue the admissible list names takes it off that list', () => {
  const decision = (until?: string) => [
    { key: 'decision', value: 'draw the flow first' },
    { key: 'why', value: 'a mockup is owed' },
    ...(until === undefined ? [] : [{ key: 'until', value: until }]),
  ];
  const holds = (ws: string[]) => ws.filter((w) => w.startsWith('DECISION_UNTIL_HOLDS_ISSUE: '));

  it('warns on a condition or a date to come, naming when it lapses and the side-act way', () => {
    const [onCondition] = holds(
      decisionUntilWarnings('decision', decision('MK-4 approved'), NOW, 'open'),
    );
    expect(onCondition).toContain('takes the issue off your admissible list');
    expect(onCondition).toContain('once `MK-4 approved` ends');
    expect(onCondition).toContain('a side act (a drawing, a follow-up)');
    const [onDate] = holds(
      decisionUntilWarnings('decision', decision('2026-10-30'), NOW, 'reopen'),
    );
    expect(onDate).toContain('on 2026-10-30T00:00:00.000Z');
  });

  it('says nothing for an issue the list does not name, a passed date, no until, or another kind', () => {
    expect(
      holds(decisionUntilWarnings('decision', decision('MK-4 approved'), NOW, 'in_progress')),
    ).toEqual([]);
    expect(holds(decisionUntilWarnings('decision', decision('2026-10-01'), NOW, 'open'))).toEqual(
      [],
    );
    expect(holds(decisionUntilWarnings('decision', decision(), NOW, 'open'))).toEqual([]);
    expect(holds(decisionUntilWarnings('routed', decision('MK-4 approved'), NOW, 'open'))).toEqual(
      [],
    );
  });

  it('the issue events card tells a side-act decision to leave `until` out', () => {
    const card = ISSUE_REST_CARDS['POST /api/issues/:id/events'];
    expect(card.practice.join(' ')).toMatch(
      /side act \(a drawing, a follow-up\)[^.]*leave `until` out/u,
    );
  });
});
