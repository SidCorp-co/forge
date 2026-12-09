// @direct-test-of packages/core/src/support/room-pilot-report.ts
import { describe, expect, it } from 'vitest';
import {
  isCorrection,
  type PilotFigures,
  type PilotRow,
  pilotFigures,
  pilotLine,
} from './room-pilot-report.js';

const t0 = Date.parse('2026-12-09T10:00:00Z');
const row = (o: Partial<PilotRow> & Pick<PilotRow, 'actor' | 'thread'>, min: number): PilotRow => ({
  room: 'r1',
  voice: 'session',
  roomKind: 'support',
  at: new Date(t0 + min * 60_000),
  text: '',
  ...o,
});

// ISS-1679 (ISS-1717 criterion 29): four figures, session rooms against old Babo, from recorded messages.
describe('the pilot comparison', () => {
  it('reads reply time, wrong-place replies, corrected guesses and owner corrections per voice', () => {
    const rows = [
      row({ actor: 'member', thread: 'a', text: 'is it live?' }, 0),
      row({ actor: 'session', thread: 'a' }, 4),
      row({ actor: 'member', thread: 'a', text: 'no, that is wrong' }, 10),
      row({ actor: 'session', thread: 'ghost' }, 12),
      row({ actor: 'member', thread: 'b', text: 'hi', voice: 'babo' }, 0),
      row({ actor: 'session', thread: 'b', voice: 'babo' }, 20),
      row({ actor: 'member', thread: 'o', text: 'sai rồi', roomKind: 'operations' }, 30), // i18n-allow: a Vietnamese correction
    ];
    const [session, babo] = pilotFigures(rows);
    expect(session).toMatchObject({
      messages: 3,
      medianReplyMinutes: 4,
      wrongPlaceReplies: 1,
      guessesCorrected: 1,
    });
    expect(babo).toMatchObject({
      medianReplyMinutes: 20,
      wrongPlaceReplies: 0,
      guessesCorrected: 0,
    });
    expect(pilotLine([session as never, babo as never])).toContain('room-session pilot');
  });
  it('counts a correction only after a reply, and says nothing while no room runs a session', () => {
    expect(isCorrection('Actually it is fine')).toBe(true);
    expect(isCorrection('Thanks')).toBe(false);
    const [s, b] = pilotFigures([row({ actor: 'member', thread: 'a', text: 'wrong' }, 0)]);
    expect(s?.guessesCorrected).toBe(0);
    expect(pilotLine([{ ...(s as PilotFigures), rooms: 0 }, b as PilotFigures])).toBe('');
  });
});
