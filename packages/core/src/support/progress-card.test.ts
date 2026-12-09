import { describe, expect, it } from 'vitest';
import { OPS_ACT_CARDS } from './ops-cards.js';
import { WORK_ACT_CARDS } from './work-cards.js';

// ISS-1565 c2 (judge, served build 4219f0581d): the support.issues card taught a status-now progress
// answer beside the one-outcome rule of the room-agent guide; each line now agrees with the rule.
describe('the support.issues card agrees with the one-outcome rule', () => {
  const going = WORK_ACT_CARDS.issues.situations[0];
  const fixed = WORK_ACT_CARDS.issues.situations[2];
  it('answers a progress ask in a users room with one line of value, then one outcome', () => {
    expect(going?.do).toContain(
      "in a users' room a person who asks for progress gets one line with what is known or what they must do, never a bare status",
    );
    expect(going?.do).toContain('to give that one outcome');
  });
  it('answers whether an issue is fixed, done or live with the outcome only, never its status or what it waits on', () => {
    expect(fixed?.do).toContain('tell the person only live, not live yet, or when');
    expect(fixed?.do).toContain(
      'never its status or what it waits on, and in a users’ room a reaction until that outcome, and one line of what is known where they ask',
    );
    expect(fixed?.do).not.toContain('its status now');
  });
  it('names the progress post as the wrong way', () => {
    expect(WORK_ACT_CARDS.issues.redFlag).toContain(
      'Posting an issue’s status or what it waits on as progress in a users’ room before the outcome',
    );
  });
  it('reads a requirement for its state and wait, never as a progress report', () => {
    expect(JSON.stringify(OPS_ACT_CARDS.requirements)).toContain(
      'state and whom it waits on, once there is an outcome to give; until then a reaction, and one line of what is known where they ask',
    );
  });
});
