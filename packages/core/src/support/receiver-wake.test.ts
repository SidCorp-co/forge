// @direct-test-of packages/core/src/support/receiver-wake.ts
import { describe, expect, it } from 'vitest';
import { wakeTargetsOf } from './receiver-wake.js';

describe('a placed message wakes the master of the project it was placed on', () => {
  it('room A (home A) about project B, offered through another record of the chat room, wakes B only (red before: A, the binding’s own)', () => {
    expect(wakeTargetsOf(['B'], ['A', 'B'], ['A'])).toEqual(['B']);
  });
  it('a project the receiver was never offered is not woken: the binding’s own is', () => {
    expect(wakeTargetsOf(['Z'], ['A', 'B'], ['A'])).toEqual(['A']);
  });
  it('a message placed on nothing wakes the binding’s own', () => {
    expect(wakeTargetsOf([], ['A', 'B'], ['A'])).toEqual(['A']);
  });
  it('wakes each project once', () => {
    expect(wakeTargetsOf(['B', 'B', 'A'], ['A', 'B'], ['A'])).toEqual(['B', 'A']);
  });
});
