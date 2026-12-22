import { describe, expect, it } from 'vitest';
import { toPlaceOf, treeBriefLine } from './tree-brief.js';

const ROOM = '11111111-1111-4111-8111-111111111111';

describe('the brief a receiver turn reads names the tree method and the messages to place (ISS-2039, ISS-2040)', () => {
  it('names the message ids to place and the exact branch read, so a turn that never opens the guide still places', () => {
    const line = treeBriefLine(ROOM, ['m-1', 'm-2']);
    expect(line).toContain('Messages of this turn to place: m-1, m-2.');
    expect(line).toContain(`POST /api/conversations/${ROOM}/tree/place`);
    expect(line).toContain(`GET /api/conversations/${ROOM}/tree/branch?message=m-1`);
    expect(line).toContain('including one that needs no reply');
  });

  it('puts the precedent and outstanding-ask reads before any question, and the reservation before the send', () => {
    const line = treeBriefLine(ROOM, ['m-1']);
    const precedents = line.indexOf('/tree/precedents');
    const reserve = line.indexOf(`(POST /api/conversations/${ROOM}/tree/asks)`);
    expect(precedents).toBeGreaterThan(-1);
    expect(line.indexOf('/tree/asks')).toBeGreaterThan(-1);
    expect(reserve).toBeGreaterThan(precedents);
    expect(line).toContain('A new ask is reserved first');
  });

  it('teaches the door for a person changing their own decision, which the agent can call', () => {
    const line = treeBriefLine(ROOM, ['m-1']);
    expect(line).toContain(`POST /api/conversations/${ROOM}/tree/decisions`);
    expect(line).toContain('replaces');
  });

  it('lists earlier waiting messages when this turn names none, and reads only a found window', () => {
    expect(treeBriefLine(ROOM, [])).toContain('No message of this turn is waiting.');
    expect(treeBriefLine(ROOM, [])).toContain('/tree/unplaced');
    expect(toPlaceOf({ found: false })).toEqual([]);
    expect(toPlaceOf({ found: true, checked: 2, unplaced: [{ id: 'a', seq: 1 }] })).toEqual(['a']);
  });
});
