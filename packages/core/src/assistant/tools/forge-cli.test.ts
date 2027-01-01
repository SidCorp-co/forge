// ISS-2410: a chat turn is bound to no box, so the CLI it runs leases under its person's seat.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const ran = vi.hoisted(() => ({ env: null as NodeJS.ProcessEnv | null }));

vi.mock('../../lib/process-group.js', () => ({
  runInOwnGroup: vi.fn(
    async (_bin: string, _argv: readonly string[], opts: { env: NodeJS.ProcessEnv }) => {
      ran.env = opts.env;
      return { stdout: '', stderr: '', code: 0, timedOut: false, error: null };
    },
  ),
}));

const { runForgeCli } = await import('./forge-cli.js');

describe('runForgeCli', () => {
  beforeEach(() => {
    ran.env = null;
  });

  it("hands the CLI its person's seat as the run id, never a word core knows nothing of", async () => {
    const userId = '0b6e4c2a-5d3f-4e1a-9c8b-7a6f5e4d3c2b';
    const projectId = '1c7f5d3b-6e4a-4f2b-8d9c-8b7a6f5e4d3c';
    await runForgeCli({
      argv: ['issue', 'ISS-1'],
      token: 'fpat_test',
      projectId,
      projectSlug: 'p',
      userId,
    });
    expect(ran.env?.FORGE_SESSION_ID).toBe(`user:${userId}`);
    expect(ran.env?.FORGE_SESSION_ID).not.toBe(`chat-${projectId}`);
  });
});
