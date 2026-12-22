// ISS-2068: a text answer cut at its token budget (finish_reason "length") with non-empty text was
// returned as complete. A fake OpenAI-compatible gateway answers it for each text-path caller's
// surface and budget: it is retried once at a larger budget, and refused by name when cut again.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ warns: [] as string[] }));

vi.mock('../../lib/env.js', () => ({
  env: { LITELLM_API_URL: 'http://fast.test', LITELLM_MODEL: 'test-fast' },
}));
vi.mock('../../lib/data-egress.js', () => ({
  egressScoped: async (_scope: unknown, text: string) => ({ ok: true, text }),
}));
vi.mock('../../lib/logger.js', () => ({
  logger: {
    info: () => {},
    error: () => {},
    warn: (_o: unknown, msg?: string) => log.warns.push(String(msg)),
  },
}));

const { callFastModel } = await import('./fast-model.js');

const gateway = { budgets: [] as number[], replies: [] as Array<{ text: string; finish: string }> };

beforeEach(() => {
  gateway.budgets = [];
  log.warns.length = 0;
  vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body) as { max_tokens?: number };
    gateway.budgets.push(body.max_tokens ?? 0);
    const r = gateway.replies.shift() ?? { text: '', finish: 'stop' };
    return new Response(
      JSON.stringify({
        id: 'x',
        created: 1,
        model: 'test-fast',
        choices: [
          { index: 0, message: { role: 'assistant', content: r.text }, finish_reason: r.finish },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
});
afterEach(() => vi.unstubAllGlobals());

const callers = [
  ['memory consolidation', 'issue', 2000],
  ['memory extraction', 'issue.comments', 400],
  ['memory reconcile', 'memory', 1500],
  ['session auto-title', 'agent-session', 24],
] as const;

describe('a fast-model text answer cut at its budget is never returned as complete (ISS-2068)', () => {
  for (const [name, surface, budget] of callers) {
    it(`${name}: cut twice is refused by name`, async () => {
      gateway.replies = [
        { text: '{"create":[{"text":"half', finish: 'length' },
        { text: '{"create":[{"text":"half a', finish: 'length' },
      ];
      const out = await callFastModel({ surface } as never, 'p', budget);
      expect(out).toBeNull();
      expect(gateway.budgets).toHaveLength(2);
      expect(gateway.budgets[1]).toBeGreaterThan(budget);
      expect(log.warns.some((m) => m.includes('LLM_ANSWER_CUT_AT_BUDGET'))).toBe(true);
    });

    it(`${name}: cut once, then complete at the larger budget, returns the complete answer`, async () => {
      gateway.replies = [
        { text: '{"create":[{"text":"half', finish: 'length' },
        { text: '{"create":[]}', finish: 'stop' },
      ];
      const out = await callFastModel({ surface } as never, 'p', budget);
      expect(out).toBe('{"create":[]}');
      expect(gateway.budgets[1]).toBeGreaterThan(budget);
    });
  }

  it('a complete answer is sent once and returned', async () => {
    gateway.replies = [{ text: 'ok', finish: 'stop' }];
    expect(await callFastModel({ surface: 'issue' } as never, 'p', 2000)).toBe('ok');
    expect(gateway.budgets).toEqual([2000]);
  });
});
