// ISS-2149 (FB-1273): a master refused SUPPORT_NOT_THE_ROOM_SESSION is told the reads that take a thread.
import { describe, expect, it } from 'vitest';

describe('masterDoors', () => {
  it('names the thread read and the context read in every voicing', async () => {
    const { masterDoors } = await import('./access.js');
    for (const v of ['converted', 'relayed', 'either'] as const) {
      const text = masterDoors(v);
      expect(text).toContain(
        'GET /api/projects/:id/support/master-posts/threads/:thread?rid=<room>',
      );
      expect(text).toContain('GET /api/projects/:id/support/context?rid=<room>&thread=<thread>');
    }
  });
});
