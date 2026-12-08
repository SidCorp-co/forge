/**
 * ISS-1696: the room agent's brief teaches answering a who-holds-this-role question with the member's
 * name, and taking a role holder or a bar from the roster or mission read in the same turn.
 *
 * @direct-test-of packages/core/src/support/prompt.ts
 */
import { describe, expect, it } from 'vitest';
import { agentOpening } from './prompt.js';

const brief = agentOpening({
  projectName: 'P',
  product: null,
  channels: ['g1'],
  ownerMode: false,
}).join('\n');

describe('the support brief on who holds a role', () => {
  it('names the member a role question asks for, from the channel record', () => {
    expect(brief).toContain("answer with that member's name, from the record below");
  });

  it('reads a role holder or a bar from this turn, else says it is not checked', () => {
    expect(brief).toContain('from the roster or mission read in this same turn');
    expect(brief).toContain('say it is not checked');
  });
});
