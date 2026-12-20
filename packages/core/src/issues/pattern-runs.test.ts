/**
 * A call on a person's credential names no run, and its refusal touches nothing (ISS-1735).
 *
 * @direct-test-of packages/core/src/issues/pattern-runs.ts
 */

import { describe, expect, it, vi } from 'vitest';
import { runOfCall } from './pattern-runs.js';

const executor = { execute: vi.fn(async () => []) };
const call = { projectId: 'p1', issueId: 'i1', box: null };

describe('runOfCall on a person credential', () => {
  it('names the step a CLI caller can take, and reads and writes nothing, so no lease is renewed', async () => {
    const out = await runOfCall({ ...call, run: 'sess-1' }, executor as never);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.refusals[0]?.detail).toContain('FORGE_SESSION_ID');
    expect(out.refusals[0]?.detail).toContain('Leave `run` out');
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('acts as the person when it names no run', async () => {
    const out = await runOfCall(call, executor as never);
    expect(out).toEqual({ ok: true, value: { box: null, session: null } });
    expect(executor.execute).not.toHaveBeenCalled();
  });
});
