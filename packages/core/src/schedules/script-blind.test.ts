import type { ScriptOpsCall } from '@forge/contracts/script-sandbox';
import { describe, expect, it } from 'vitest';
import { blindOf } from './script-dispatch.js';

/** @direct-test-of packages/core/src/schedules/script-dispatch.ts */
const call = (name: string, over: Partial<ScriptOpsCall> = {}): ScriptOpsCall => ({
  name,
  outcome: 'answered',
  exitCode: 0,
  ...over,
});

describe('blindOf: a fire that read nothing', () => {
  it('7 of 7 ops calls at exit 1 is blind (the epod watch)', () => {
    const calls = Array.from({ length: 7 }, (_, i) => call(`read${i}`, { exitCode: 1 }));
    expect(blindOf(calls, { wake: false })).toContain('all 7 ops calls failed');
  });
  it('refused, failed and timed-out calls count as failed', () => {
    expect(
      blindOf(
        [call('a', { outcome: 'refused' }), call('b', { timedOut: true, exitCode: null })],
        null,
      ),
    ).not.toBeNull();
  });
  it('one answered call keeps the fire sighted', () => {
    expect(blindOf([call('a', { exitCode: 1 }), call('b')], null)).toBeNull();
  });
  it('no calls and no self-report is not blind', () => {
    expect(blindOf([], { wake: false })).toBeNull();
  });
  it('a script that says it is blind is, with its why', () => {
    expect(blindOf([], { blind: true, why: 'no box' })).toContain('no box');
  });
});
