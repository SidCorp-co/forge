import { describe, expect, it } from 'vitest';
import { isAgentPass } from './agent-heartbeat.js';

/** @direct-test-of packages/core/src/servers/agent-heartbeat.ts */

// ISS-1225 c7: only the agent's pass over the approved commands stamps a machine; a read of one
// machine's history, a page, or a person's list does not, or a quiet agent would read fresh.
describe('which list of commands is the agent’s heartbeat', () => {
  it('is the agent’s pass over the project’s approved commands', () => {
    expect(isAgentPass({ state: 'approved' }, 'agent')).toBe(true);
  });
  it('is not a person’s list, a machine’s history, a page, or another state', () => {
    expect(isAgentPass({ state: 'approved' }, 'human')).toBe(false);
    expect(isAgentPass({ state: 'approved', server: 'm' }, 'agent')).toBe(false);
    expect(isAgentPass({ state: 'approved', before: 'x' }, 'agent')).toBe(false);
    expect(isAgentPass({ state: 'failed' }, 'agent')).toBe(false);
    expect(isAgentPass({}, 'agent')).toBe(false);
  });
});
