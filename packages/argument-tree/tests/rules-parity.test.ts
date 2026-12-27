// @direct-test-of packages/core/src/conversations/tree-rules.ts
// @direct-test-of packages/argument-tree/src/rules.ts
// The rules are a copy of core's pure guards until core re-exports them (README, follow-ups). This
// fails the day either file changes alone.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import * as core from '../../core/src/conversations/tree-rules.js';
import * as mine from '../src/rules.js';

it('the copy is byte-for-byte core\'s file below its first comment line', () => {
  const a = readFileSync(fileURLToPath(new URL('../src/rules.ts', import.meta.url)), 'utf8').split('\n').slice(1).join('\n');
  const b = readFileSync(fileURLToPath(new URL('../../core/src/conversations/tree-rules.ts', import.meta.url)), 'utf8');
  expect(a).toBe(b);
});

it('and answers as core\'s does on planted cases', () => {
  expect(mine.statementCopies('Refund Policy!', 'refund   policy')).toBe(core.statementCopies('Refund Policy!', 'refund   policy'));
  expect(mine.keyOf('Refund  policy.')).toBe(core.keyOf('Refund  policy.'));
  expect(Object.keys(mine).sort()).toEqual(Object.keys(core).sort());
});
