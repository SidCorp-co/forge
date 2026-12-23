import { describe, expect, it } from 'vitest';
import { forgetTurn, lastTurnOf, noteTurn } from './last-turn.js';

describe('the room’s last turn', () => {
  it('stays the running turn while hand-overs beside it are refused, in whichever order', () => {
    const [ran, second, third] = [new Date(1000), new Date(2000), new Date(3000)];
    noteTurn('r1', ran);
    noteTurn('r1', second);
    noteTurn('r1', third);
    forgetTurn('r1', second);
    expect(lastTurnOf('r1')).toBe(third);
    forgetTurn('r1', third);
    expect(lastTurnOf('r1')).toBe(ran);
  });

  it('is none where the only hand-over was refused', () => {
    const at = new Date(1000);
    noteTurn('r2', at);
    forgetTurn('r2', at);
    expect(lastTurnOf('r2')).toBeNull();
  });
});
