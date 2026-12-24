import { describe, expect, it } from 'vitest';
import { createSchema } from './routes.js';

/** @direct-test-of packages/core/src/schedules/routes.ts */

// Debt 8b35a08a: creating a cleanup schedule was refused `prompt is required when kind is "prompt"`
// though the served card says cleanup takes a gate script. A cleanup names its own work, like a
// daily_review: its one free field is the gate script.
const base = {
  projectId: '0b8e6f4a-2c1d-4e3f-9a5b-7c6d8e9f0a1b',
  name: 'Cleanup',
  cron: '0 2 * * *',
};

describe('creating a cleanup schedule', () => {
  it('takes no prompt and no script', () => {
    expect(createSchema.safeParse({ ...base, kind: 'cleanup' }).success).toBe(true);
  });
  it('takes a gate script', () => {
    expect(
      createSchema.safeParse({ ...base, kind: 'cleanup', script: 'return { wake: false };' })
        .success,
    ).toBe(true);
  });
  it('refuses a prompt, naming the kind and why (it runs the cleanup window)', () => {
    const out = createSchema.safeParse({ ...base, kind: 'cleanup', prompt: 'do it' });
    expect(out.success).toBe(false);
    expect(out.error?.issues.map((i) => i.message).join(' ')).toContain(
      'prompt must be omitted when kind is "cleanup"',
    );
  });
  it('still wants a prompt of a prompt schedule', () => {
    expect(createSchema.safeParse({ ...base, kind: 'prompt' }).success).toBe(false);
  });
});
